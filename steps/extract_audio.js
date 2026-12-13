// steps/extract_audio.js — FFmpeg: any video/audio → mono 16 kHz WAV (what Whisper wants).
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";

const run = promisify(execFile);

export async function extractAudio(srcPath, dstPath) {
  if (!fs.existsSync(srcPath)) throw new Error(`Source file missing: ${srcPath}`);
  // -vn = drop video · -ac 1 = mono · -ar 16000 = Whisper's native rate
  await run("ffmpeg", [
    "-y",
    "-i", srcPath,
    "-vn",
    "-ac", "1",
    "-ar", "16000",
    "-c:a", "pcm_s16le",
    dstPath,
  ], { maxBuffer: 1024 * 1024 * 16 });
  return dstPath;
}
