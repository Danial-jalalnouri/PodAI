-- PodAI v1 schema — two tables, that's all.
-- The `outputs` table doubles as the checkpoint system:
-- before running a step, check if the row exists. If it does, skip it.

CREATE TABLE IF NOT EXISTS episodes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  filename    text NOT NULL,
  media_type  text,                       -- 'video' | 'audio'
  status      text NOT NULL DEFAULT 'queued',  -- 'queued|running|done|failed'
  stage       text,                       -- 'extracting|transcribing|writing|imaging|packaging'
  error       text,
  locked_at   timestamptz,                -- crash recovery: stale locks get re-queued
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS outputs (
  episode_id uuid NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  kind       text NOT NULL,               -- 'audio|transcript|notes|chapters|blog|posts|newsletter|image1…'
  body       text,                        -- small text outputs, ready to render
  path       text,                        -- files (wav, srt, images) — relative to project root
  cost_usd   numeric NOT NULL DEFAULT 0,  -- what this output actually cost us
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (episode_id, kind)
);

CREATE INDEX IF NOT EXISTS episodes_status_idx ON episodes (status, created_at);
