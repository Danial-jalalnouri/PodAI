// steps/ai_text.js — every text deliverable goes through ONE OpenRouter function.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PROMPTS_DIR = path.join(ROOT, "prompts");

const MODEL = process.env.LLM_MODEL || "deepseek/deepseek-chat";
const OPENROUTER = "https://openrouter.ai/api/v1/chat/completions";

/** Load a plain prompt template and fill {{placeholders}}. */
export function loadPrompt(file, vars = {}) {
  let prompt = fs.readFileSync(path.join(PROMPTS_DIR, file), "utf-8");
  for (const [k, v] of Object.entries(vars)) {
    prompt = prompt.replaceAll(`{{${k}}}`, String(v));
  }
  return prompt;
}

/** One chat completion. Returns { data, cost } — cost in USD, straight from OpenRouter. */
async function complete(prompt, { json = true, retry = 2 } = {}) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY is not set — copy .env.example to .env and add your key.");

  let lastErr;
  for (let attempt = 0; attempt <= retry; attempt++) {
    const content = attempt === 0 ? prompt : `${prompt}\n\nYour previous answer was invalid: ${lastErr.message}\nReturn ONLY valid JSON this time.`;
    try {
      const r = await fetch(OPENROUTER, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "http://localhost:3000",
          "X-Title": "PodAI",
        },
        body: JSON.stringify({
          model: MODEL,
          messages: [
            { role: "system", content: "You are a podcast content editor. You follow output format instructions exactly." },
            { role: "user", content },
          ],
          ...(json ? { response_format: { type: "json_object" } } : {}),
        }),
      });
      if (!r.ok) throw new Error(`LLM ${r.status}: ${(await r.text()).slice(0, 300)}`);
      const data = await r.json();
      const raw = data.choices?.[0]?.message?.content ?? "";
      const parsed = json ? JSON.parse(raw) : { text: raw };
      return { data: parsed, cost: data.usage?.cost ?? 0 };
    } catch (e) {
      lastErr = e;
      if (attempt === retry) throw e;
      console.warn(`[llm] attempt ${attempt + 1} failed: ${e.message}`);
    }
  }
  throw lastErr;
}

/** Run one prompt file → validated JSON (or {text} for plain text). */
export async function ask(promptFile, vars) {
  const wantsJson = promptFile !== "blog_post.txt" && promptFile !== "newsletter.txt";
  return complete(loadPrompt(promptFile, vars), { json: wantsJson });
}

/** Hard safety valve: fail the episode instead of looping money away. */
export async function checkCostCap(episodeId, totalCost) {
  const cap = Number(process.env.MAX_COST_PER_EPISODE ?? 0.5);
  if (totalCost > cap) {
    throw new Error(`Cost cap reached ($${totalCost.toFixed(4)} > $${cap}) — episode stopped to protect your wallet.`);
  }
}
