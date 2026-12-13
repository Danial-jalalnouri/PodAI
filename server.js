// server.js — PodAI v1: ONE process = pages + upload + background worker.
// Run: npm start  →  http://127.0.0.1:3000
import "dotenv/config";
import express from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

import {
  createEpisode, getEpisode, listEpisodes, setStage, setStatus,
  claimNextJob, resetStaleJobs, getOutputs, saveOutput, totalCost, q,
} from "./db.js";
import { extractAudio } from "./steps/extract_audio.js";
import { transcribe } from "./steps/transcribe.js";
import { ask, checkCostCap } from "./steps/ai_text.js";
import { generateImage } from "./steps/ai_image.js";
import { clerkMiddleware, getAuth } from "@clerk/express";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const UPLOADS = path.join(ROOT, "storage", "uploads");
const ARTIFACTS = path.join(ROOT, "storage", "artifacts");
fs.mkdirSync(UPLOADS, { recursive: true });
fs.mkdirSync(ARTIFACTS, { recursive: true });

const VIDEO_EXTS = new Set([".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".opus"]);
const TEXT_EXT = { transcript: "srt", notes: "md", chapters: "json", blog: "md", posts: "json", newsletter: "txt" };

const app = express();
app.set("view engine", "ejs");
app.set("views", path.join(ROOT, "views"));
app.use(express.urlencoded({ extended: true }));
app.use("/static", express.static(path.join(ROOT, "public")));
app.get("/static/htmx.min.js", (_req, res) =>
  res.sendFile(path.join(ROOT, "node_modules", "htmx.org", "dist", "htmx.min.js")));

/* ================= AUTH (Clerk) =================
   Enabled only when both keys are present in .env — without them the app
   runs open exactly as before, so local/dev/deploys never break. */
const CLERK_ON = Boolean(process.env.CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY);
const CLERK_PK = process.env.CLERK_PUBLISHABLE_KEY ?? "";
// publishable key encodes the Frontend API domain: pk_<env>_<base64("domain$")>
const CLERK_FAPI = CLERK_PK
  ? "https://" + Buffer.from(CLERK_PK.split("_")[2], "base64").toString().replace(/\$$/, "")
  : "";
if (CLERK_ON) app.use(clerkMiddleware());

// every view gets `auth` (userId), `pk` and `fapi` (Clerk CDN origin)
app.use((req, res, next) => {
  res.locals.auth = CLERK_ON ? getAuth(req) : { userId: null };
  res.locals.pk = CLERK_PK;
  res.locals.fapi = CLERK_FAPI;
  next();
});

// public pages (sign-in / sign-up render Clerk's components client-side)
app.get("/sign-in", (_req, res) => res.render("sign-in"));
app.get("/sign-up", (_req, res) => res.render("sign-up"));

// everything below this line requires a signed-in user
const mustBeSignedIn = (req, res, next) => {
  if (!CLERK_ON || res.locals.auth.userId) return next();
  if (req.get("HX-Request")) { // HTMX polls get a full-page redirect, not a partial
    res.set("HX-Redirect", "/sign-in");
    return res.status(401).end();
  }
  return res.redirect("/sign-in");
};
app.use(mustBeSignedIn);

/* ================= ROUTES (five of them) ================= */

// 1. GET / — upload page + recent episodes
app.get("/", async (_req, res) => {
  res.render("index", { episodes: await listEpisodes(20) });
});

// 2. POST /episodes — save file to storage/, insert a queued row
const prepareDir = (req, res, next) => {
  req.episodeId = crypto.randomUUID();
  req.uploadDir = path.join(UPLOADS, req.episodeId);
  fs.mkdirSync(req.uploadDir, { recursive: true });
  next();
};
const upload = multer({
  limits: { fileSize: 1024 * 1024 * 1024 }, // 1 GB
  storage: multer.diskStorage({
    destination: (req, _file, cb) => cb(null, req.uploadDir),
    filename: (_req, file, cb) => cb(null, "source" + path.extname(file.originalname).toLowerCase()),
  }),
});

app.post("/episodes", prepareDir, upload.single("file"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).send("No file uploaded.");
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (!VIDEO_EXTS.has(ext) && !AUDIO_EXTS.has(ext)) {
      fs.rmSync(req.uploadDir, { recursive: true, force: true });
      return res.status(400).send(`Unsupported file type "${ext}". Use a video or audio file.`);
    }
    // disk-space sanity check: refuse the upload instead of crashing at 90%
    const stat = await fs.promises.statfs(UPLOADS);
    if (stat.bavail * stat.bsize < 1024 * 1024 * 1024) {
      fs.rmSync(req.uploadDir, { recursive: true, force: true });
      return res.status(400).send("Server is low on disk space (<1 GB free) — clean up storage/ first.");
    }
    const ep = await createEpisode({
      id: req.episodeId, // same id the file was saved under
      filename: req.file.originalname,
      mediaType: VIDEO_EXTS.has(ext) ? "video" : "audio",
    });
    res.redirect(`/episodes/${ep.id}`);
  } catch (e) {
    console.error(e);
    res.status(500).send("Upload failed: " + e.message);
  }
});

// 3. GET /episodes/:id — full page; HTMX polls the same URL for the partial
app.get("/episodes/:id", async (req, res) => {
  const episode = await getEpisode(req.params.id);
  if (!episode) return res.status(404).send("Episode not found");
  const outputs = await getOutputs(episode.id);
  const cost = await totalCost(episode.id);
  const locals = { episode, outputs, cost, stages: STAGES };
  if (req.get("HX-Request")) return res.render("partials/status", locals);
  res.render("episode", locals);
});

// 4. GET /episodes/:id/download/:kind — text from body, files from disk
app.get("/episodes/:id/download/:kind", async (req, res) => {
  const { id, kind } = req.params;
  const outputs = await getOutputs(id);
  const out = outputs[kind];
  if (!out) return res.status(404).send("Not generated (yet)");
  if (out.path && fs.existsSync(path.join(ROOT, out.path))) {
    if (kind.startsWith("image")) return res.sendFile(path.join(ROOT, out.path)); // inline for <img>
    return res.download(path.join(ROOT, out.path), path.basename(out.path));
  }
  if (out.body != null) {
    const ext = TEXT_EXT[kind] ?? "txt";
    res.setHeader("Content-Disposition", `attachment; filename="${kind}.${ext}"`);
    res.type(ext === "json" ? "application/json" : "text/plain");
    return res.send(out.body);
  }
  res.status(404).send("File missing");
});

// 5. POST /episodes/:id/retry — checkpoints protect the cost of a retry
app.post("/episodes/:id/retry", async (req, res) => {
  const ep = await getEpisode(req.params.id);
  if (!ep) return res.status(404).send("Not found");
  if (ep.status === "failed") await setStatus(ep.id, "queued");
  res.redirect(`/episodes/${ep.id}`);
});

/* ================= PIPELINE ================= */

const STAGES = ["extracting", "transcribing", "writing", "imaging", "packaging"];

async function runPipeline(id) {
  const ep = await getEpisode(id);
  const workDir = path.join(ARTIFACTS, id);
  fs.mkdirSync(workDir, { recursive: true });
  const rel = (p) => path.relative(ROOT, p);

  // A — FFmpeg (video or audio → 16 kHz mono wav)
  await setStage(id, "extracting");
  const wavPath = path.join(workDir, "audio.wav");
  let outs = await getOutputs(id);
  if (!outs.audio) {
    await extractAudio(path.join(UPLOADS, id, "source" + path.extname(ep.filename).toLowerCase()), wavPath);
    await saveOutput({ episodeId: id, kind: "audio", path: rel(wavPath) });
  }

  // B — Whisper (local, $0)
  await setStage(id, "transcribing");
  outs = await getOutputs(id);
  const srtPath = path.join(workDir, "transcript.srt");
  if (!outs.transcript) {
    const { text } = await transcribe(wavPath, srtPath);
    await saveOutput({ episodeId: id, kind: "transcript", body: text, path: rel(srtPath) });
  } else if (!fs.existsSync(path.join(ROOT, outs.transcript.path))) {
    // transcript row exists but file was deleted → re-transcribe is the only way to rebuild the srt
    const { text } = await transcribe(wavPath, srtPath);
    await saveOutput({ episodeId: id, kind: "transcript", body: text, path: rel(srtPath) });
  }

  // chapters need the timed SRT; everything else gets the plain transcript
  const current = await getOutputs(id);
  const savedSrt = current.transcript.path && path.join(ROOT, current.transcript.path);
  const srtDump = fs.existsSync(srtPath)
    ? fs.readFileSync(srtPath, "utf-8")
    : savedSrt && fs.existsSync(savedSrt)
      ? fs.readFileSync(savedSrt, "utf-8")
      : current.transcript.body;
  const transcriptText = current.transcript.body;

  // C — five text deliverables (each one checkpointed = free on retry)
  await setStage(id, "writing");
  const textJobs = [
    ["notes", "show_notes.txt", { transcript: transcriptText }],
    ["chapters", "chapters.txt", { transcript: srtDump }],
    ["blog", "blog_post.txt", { transcript: transcriptText }],
    ["posts", "social_posts.txt", { transcript: transcriptText }],
    ["newsletter", "newsletter.txt", { transcript: transcriptText }],
  ];
  for (const [kind, file, vars] of textJobs) {
    const existing = (await getOutputs(id))[kind];
    if (existing) continue;
    const { data, cost } = await ask(file, vars);
    const body = ["blog", "newsletter"].includes(kind) ? data.text : JSON.stringify(data, null, 2);
    await saveOutput({ episodeId: id, kind, body, costUsd: cost });
    await checkCostCap(id, await totalCost(id));
  }

  // D — one image per social post (parallel; a failed image never fails the episode)
  await setStage(id, "imaging");
  let posts = [];
  try { posts = JSON.parse((await getOutputs(id)).posts.body).posts || []; } catch { posts = []; }
  await Promise.all(posts.slice(0, 4).map(async (p, i) => {
    const kind = `image${i + 1}`;
    if ((await getOutputs(id))[kind]) return;
    try {
      const { path: imgPath, cost } = await generateImage(p.image_prompt, path.join(workDir, `${kind}.png`));
      await saveOutput({ episodeId: id, kind, path: rel(imgPath), costUsd: cost });
    } catch (e) {
      console.warn(`[image] ${kind} failed, saving placeholder: ${e.message}`);
      await saveOutput({ episodeId: id, kind, body: JSON.stringify({ placeholder: p.caption, error: String(e.message).slice(0, 200) }) });
    }
    await checkCostCap(id, await totalCost(id));
  }));

  // E — package: everything is already on disk under storage/artifacts/{id}/
  await setStage(id, "packaging");
  await fs.promises.writeFile(
    path.join(workDir, "manifest.json"),
    JSON.stringify({ episode: ep.id, title: ep.filename, generatedAt: new Date().toISOString() }, null, 2)
  );
}

/* ================= WORKER (lives in this same process) ================= */

let busy = false;
async function workerTick() {
  if (busy) return; // never overlap jobs
  busy = true;
  try {
    await resetStaleJobs();
    const job = await claimNextJob();
    if (job) {
      console.log(`[worker] processing ${job.id} (${job.filename})`);
      try {
        await runPipeline(job.id);
        await setStatus(job.id, "done");
        console.log(`[worker] ${job.id} done`);
      } catch (e) {
        console.error(`[worker] ${job.id} failed:`, e.message);
        await setStatus(job.id, "failed", String(e.message || e).slice(0, 500));
      }
    }
  } catch (e) {
    console.error("[worker] tick error:", e);
  } finally {
    busy = false;
  }
}
setInterval(workerTick, 5000);
// Crash recovery at boot: only this process runs jobs, so ANY row still marked
// 'running' at startup is orphaned by a restart → re-queue it immediately.
poolRunningRecovery();
async function poolRunningRecovery() {
  try {
    const { rowCount } = await q(
      "UPDATE episodes SET status='queued', locked_at=NULL, stage=NULL WHERE status='running'"
    );
    if (rowCount) console.log(`[worker] re-queued ${rowCount} interrupted job(s) from a previous run`);
  } catch (e) {
    console.error("[worker] recovery failed:", e.message);
  }
}

/* ================= START ================= */

const PORT = Number(process.env.PORT ?? 3000);
app.listen(PORT, () => {
  console.log(`\n  🎙 PodAI → http://127.0.0.1:${PORT}\n`);
  if (!process.env.OPENROUTER_API_KEY) {
    console.log("  ⚠ OPENROUTER_API_KEY not set — transcription works, AI outputs will fail.");
    console.log("    Copy .env.example → .env and add your key.\n");
  }
});
