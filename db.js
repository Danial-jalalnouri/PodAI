// db.js — Postgres pool + the handful of queries the whole app needs.
import pg from "pg";

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
});

export const q = (text, params) => pool.query(text, params);

/* ---------- episodes ---------- */

export async function createEpisode({ id, filename, mediaType }) {
  const { rows } = await q(
    "INSERT INTO episodes (id, filename, media_type) VALUES ($1, $2, $3) RETURNING *",
    [id, filename, mediaType]
  );
  return rows[0];
}

export async function getEpisode(id) {
  const { rows } = await q("SELECT * FROM episodes WHERE id = $1", [id]);
  return rows[0];
}

export async function listEpisodes(limit = 20) {
  const { rows } = await q(
    "SELECT * FROM episodes ORDER BY created_at DESC LIMIT $1",
    [limit]
  );
  return rows;
}

export async function setStage(id, stage) {
  await q("UPDATE episodes SET stage = $2 WHERE id = $1", [id, stage]);
}

export async function setStatus(id, status, error = null) {
  await q(
    "UPDATE episodes SET status = $2, error = $3, stage = NULL, locked_at = NULL WHERE id = $1",
    [id, status, error]
  );
}

/** Claim the oldest queued episode, atomically. SKIP LOCKED = safe even with 2 workers. */
export async function claimNextJob() {
  const { rows } = await q(
    `UPDATE episodes SET status = 'running', locked_at = now()
     WHERE id = (
       SELECT id FROM episodes
       WHERE status = 'queued'
       ORDER BY created_at
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     RETURNING *`
  );
  return rows[0];
}

/** A job stuck in 'running' for >30 min (crashed laptop) goes back to 'queued'. */
export async function resetStaleJobs() {
  await q(
    `UPDATE episodes SET status = 'queued', locked_at = NULL, error = NULL
     WHERE status = 'running' AND locked_at < now() - interval '30 minutes'`
  );
}

/* ---------- outputs (= checkpoints) ---------- */

export async function getOutputs(episodeId) {
  const { rows } = await q(
    "SELECT * FROM outputs WHERE episode_id = $1",
    [episodeId]
  );
  const byKind = {};
  for (const r of rows) byKind[r.kind] = r;
  return byKind;
}

export async function saveOutput({ episodeId, kind, body = null, path = null, costUsd = 0 }) {
  await q(
    `INSERT INTO outputs (episode_id, kind, body, path, cost_usd)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (episode_id, kind)
     DO UPDATE SET body = EXCLUDED.body, path = EXCLUDED.path,
                   cost_usd = outputs.cost_usd + EXCLUDED.cost_usd`,
    [episodeId, kind, body, path, costUsd]
  );
}

export async function totalCost(episodeId) {
  const { rows } = await q(
    "SELECT COALESCE(SUM(cost_usd), 0)::float AS c FROM outputs WHERE episode_id = $1",
    [episodeId]
  );
  return rows[0].c;
}
