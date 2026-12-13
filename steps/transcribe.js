// steps/transcribe.js — Whisper runs inside this Node process. Local, $0, no API.
import fs from "node:fs";
import { pipeline } from "@huggingface/transformers";

let asrPromise = null;

async function getAsr() {
  if (!asrPromise) {
    const model = process.env.WHISPER_MODEL || "Xenova/whisper-small";
    console.log(`[whisper] loading ${model} (downloaded once, then cached)…`);
    asrPromise = pipeline("automatic-speech-recognition", model, {
      dtype: "q8",
      device: "cpu",
    });
  }
  return asrPromise;
}

/** Minimal WAV reader for ffmpeg's output: PCM s16le, any channel count → mono Float32 @ 16 kHz. */
function readWavMono(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.toString("ascii", 0, 4) !== "RIFF") throw new Error("Not a WAV file");
  let offset = 12;
  let fmt = null;
  let data = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === "fmt ") {
      fmt = {
        channels: buf.readUInt16LE(offset + 10),
        sampleRate: buf.readUInt32LE(offset + 12),
        bitsPerSample: buf.readUInt16LE(offset + 22),
      };
    } else if (id === "data") {
      data = buf.subarray(offset + 8, offset + 8 + size);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error("Malformed WAV: missing fmt/data chunk");
  if (fmt.bitsPerSample !== 16) throw new Error(`Expected 16-bit WAV, got ${fmt.bitsPerSample}`);

  const samples = data.length / 2;
  const out = new Float32Array(samples);
  for (let i = 0; i < samples; i++) out[i] = data.readInt16LE(i * 2) / 32768;

  if (fmt.channels === 1) return out;
  // downmix to mono
  const mono = new Float32Array(samples / fmt.channels);
  for (let i = 0; i < mono.length; i++) {
    let sum = 0;
    for (let c = 0; c < fmt.channels; c++) sum += out[i * fmt.channels + c];
    mono[i] = sum / fmt.channels;
  }
  return mono;
}

const ts = (sec) => {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${String(m).padStart(2, "0")}:${r.toFixed(3).padStart(6, "0")}`;
};

/** Group word timestamps into subtitle lines (≤10 words, ≤6 s, break on pauses). */
function wordsToSrt(words) {
  const lines = [];
  let cur = null;
  for (const w of words) {
    if (!cur) cur = { start: w[0], end: w[1], text: w[2] };
    else {
      const gap = w[0] - cur.end;
      const dur = w[0] - cur.start;
      if (cur.text.split(/\s+/).length >= 10 || gap > 1.0 || dur > 6) {
        lines.push(cur);
        cur = { start: w[0], end: w[1], text: w[2] };
      } else {
        cur.end = w[1];
        cur.text += " " + w[2];
      }
    }
  }
  if (cur) lines.push(cur);
  return lines
    .map((l, i) => `${i + 1}\n${ts(l.start)} --> ${ts(l.end)}\n${l.text}\n`)
    .join("\n");
}

/**
 * Transcribe a 16 kHz mono WAV.
 * Returns { text, srt } — srt is also written to disk and reused as real subtitles.
 */
export async function transcribe(wavPath, srtPath) {
  const pcm = readWavMono(wavPath);
  const asr = await getAsr();

  const out = await asr(pcm, {
    chunk_length_s: 30,
    stride_length_s: 5,
    return_timestamps: "word",
  });

  const words = (out.chunks || []).map((c) => [c.timestamp[0], c.timestamp[1] ?? c.timestamp[0] + 0.5, c.text.trim()]);
  const text = (out.text || "").trim();
  const wordCount = text ? text.split(/\s+/).length : 0;

  if (wordCount < 5) {
    const err = new Error(
      "No speech detected — this looks like music or silence. PodAI needs spoken audio."
    );
    err.noSpeech = true;
    throw err;
  }

  const srt = wordsToSrt(words);
  fs.writeFileSync(srtPath, srt, "utf-8");
  return { text, srt, wordCount };
}
