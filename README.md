# 🎙 PodAI v1

Upload a podcast episode (video or audio) → get a full content pack:

**transcript (.srt) · show notes · chapters · blog post · 4 social posts with images · newsletter paragraph**

Built exactly as planned in `startup-types.html` (⚙️ How PodAI Is Built):

- **Node.js everywhere** — one language for backend *and* frontend (Express + EJS + HTMX)
- **One process** — `npm start` serves the pages, accepts uploads *and* runs the pipeline
- **Postgres only** — the `episodes` table doubles as the job queue (`FOR UPDATE SKIP LOCKED`), no Redis
- **No Docker** — plain commands in a terminal
- **One AI provider — OpenRouter** — text (`/api/v1/chat/completions`) and images (`/api/v1/images`),
  each on its own cheapest model (DeepSeek/Qwen class for text, Recraft/Seedream class for images)
- **Files stay on this server** — a local `storage/` folder, no S3/R2
- **Local, free Whisper** — speech → text inside the Node process (`@huggingface/transformers`, ONNX)

## Run it locally

```bash
# 0. once: ffmpeg + postgres on your machine (brew install ffmpeg postgresql@17)

# 1. database
npm run setup            # createdb podai + applies schema.sql

# 2. dependencies + config
npm install
cp .env.example .env     # then add your OPENROUTER_API_KEY

# 3. one command — pages, upload AND the worker
npm start                # → http://127.0.0.1:3000
```

Useful:

```bash
npm run models           # list the cheapest OpenRouter text/image models with live pricing
npm run dev              # node --watch (restarts on change)
```

## How it works

```
upload → storage/uploads/{id}/
   ↓  (worker polls Postgres every 5s, claims one job)
1. extracting    ffmpeg  → storage/artifacts/{id}/audio.wav     $0
2. transcribing  whisper → storage/artifacts/{id}/transcript.srt $0
3. writing       5 × OpenRouter text calls (notes, chapters, blog, social, newsletter)
4. imaging       4 × OpenRouter image calls (one per post, in parallel)
5. packaging     manifest → status: done
```

Every step's result is saved to the `outputs` table **before** the next step starts —
that table *is* the checkpoint system, so a retry or crash re-does zero paid work.

Cost safety: each AI response's real cost (`usage.cost`) is stored in `outputs.cost_usd`;
if the episode total passes `MAX_COST_PER_EPISODE` (default $0.50) it fails fast instead of looping.

## Project layout

```
server.js            Express app + background worker (one process, one file)
db.js                pg pool + the 6 queries the app needs
schema.sql           CREATE TABLE episodes, outputs
steps/               extract_audio.js (ffmpeg) · transcribe.js (whisper)
                     ai_text.js (OpenRouter chat) · ai_image.js (OpenRouter images)
prompts/             5 plain .txt templates — tune them without touching code
views/               EJS: index · episode · partials/status (polled by HTMX)
public/              style.css + htmx.min.js (served from node_modules, no CDN)
storage/uploads/     your source files
storage/artifacts/   audio.wav · transcript.srt · images · manifest.json
scripts/setup.sh     db bootstrap · scripts/list-models.js  cheap-model discovery
```

## Notes

- The first transcription downloads the Whisper model (~500 MB) once; it's cached afterwards.
- No `OPENROUTER_API_KEY`? Everything except the AI outputs still works (transcription included).
- Backups = `pg_dump podai` + copy the `storage/` folder.
