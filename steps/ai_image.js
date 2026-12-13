// steps/ai_image.js — images from OpenRouter too (POST /api/v1/images), cheapest per-image model.
import fs from "node:fs";

const OPENROUTER_IMAGES = "https://openrouter.ai/api/v1/images";

async function tryModel(model, prompt) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY is not set");

  const r = await fetch(OPENROUTER_IMAGES, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "http://localhost:3000",
      "X-Title": "PodAI",
    },
    body: JSON.stringify({
      model,
      prompt,
      aspect_ratio: "1:1",      // square, ready for Instagram
      quality: "low",           // cheapest tier where supported
      response_format: "b64_json",
      n: 1,
    }),
  });
  if (!r.ok) throw new Error(`IMAGE ${r.status}: ${(await r.text()).slice(0, 300)}`);

  const j = await r.json();
  const item = j.data?.[0];
  if (item?.b64_json) return { buf: Buffer.from(item.b64_json, "base64"), cost: j.usage?.cost ?? 0 };
  if (item?.url) {
    const img = await fetch(item.url);
    return { buf: Buffer.from(await img.arrayBuffer()), cost: j.usage?.cost ?? 0 };
  }
  throw new Error("Image response had no data");
}

/**
 * Generate one square image. Tries IMAGE_MODEL, then IMAGE_MODEL_FALLBACK.
 * Throws on failure — the caller decides on a placeholder card.
 */
export async function generateImage(prompt, destPath) {
  const models = [process.env.IMAGE_MODEL, process.env.IMAGE_MODEL_FALLBACK].filter(Boolean);
  let lastErr;
  for (const model of models) {
    try {
      const { buf, cost } = await tryModel(model, prompt);
      fs.writeFileSync(destPath, buf);
      return { path: destPath, cost };
    } catch (e) {
      lastErr = e;
      console.warn(`[image] ${model} failed: ${e.message}`);
    }
  }
  throw lastErr ?? new Error("No image model configured");
}
