#!/usr/bin/env bash
# One-time local setup: create the database and apply schema.sql
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v psql >/dev/null; then
  echo "psql not found — install Postgres first (brew install postgresql@17)"
  exit 1
fi

createdb podai 2>/dev/null || echo "database 'podai' already exists"
psql podai -f schema.sql
echo "✓ schema applied — now: cp .env.example .env  (add your OpenRouter key), then npm start"
