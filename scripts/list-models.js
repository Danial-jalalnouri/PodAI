// scripts/list-models.js — discover the cheapest OpenRouter models with live pricing.
// Usage: npm run models   (then put the ids in .env as LLM_MODEL / IMAGE_MODEL)
const key = process.env.OPENROUTER_API_KEY;

async function get(url) {
  const r = await fetch(url, key ? { headers: { Authorization: `Bearer ${key}` } } : {});
  if (!r.ok) throw new Error(`${url} → ${r.status}`);
  return r.json();
}

const fmt = (p) => {
  if (p == null) return "?";
  const prompt = p.prompt ?? p.input ?? 0;
  const comp = p.completion ?? p.output ?? 0;
  return `$${(prompt * 1e6).toFixed(2)}/M in · $${(comp * 1e6).toFixed(2)}/M out`;
};

try {
  const models = await get("https://openrouter.ai/api/v1/models");
  const text = models.data
    .filter((m) => m.architecture?.output_modalities?.includes("text") && m.pricing)
    .map((m) => ({ id: m.id, cost: (Number(m.pricing.prompt) + Number(m.pricing.completion)) * 1000, price: fmt(m.pricing) }))
    .sort((a, b) => a.cost - b.cost)
    .slice(0, 15);
  console.log("\nCheapest TEXT models (per 1k tokens incl.):");
  for (const m of text) console.log(`  ${m.id.padEnd(45)} ${m.price}`);
} catch (e) {
  console.log("text models:", e.message);
}

try {
  const imgs = await get("https://openrouter.ai/api/v1/images/models");
  const list = (imgs.data ?? [])
    .map((m) => ({ id: m.id, price: m.pricing ? fmt(m.pricing) : "?" }))
    .slice(0, 25);
  console.log("\nIMAGE models:");
  for (const m of list) console.log(`  ${m.id.padEnd(45)} ${m.price}`);
  console.log("\n→ put ids in .env as LLM_MODEL / IMAGE_MODEL / IMAGE_MODEL_FALLBACK");
} catch (e) {
  console.log("image models:", e.message);
}
