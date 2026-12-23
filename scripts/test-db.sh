#!/usr/bin/env bash
# Runs the database migrations and security tests against a throwaway LOCAL
# PostgreSQL database. Never point this at your Supabase project.
#   PGHOST/PGPORT/PGUSER select the local server (defaults: localhost:5432, postgres).
set -euo pipefail
cd "$(dirname "$0")/.."
DB="rentmate_test_$$"
export PGUSER="${PGUSER:-postgres}"
createdb "$DB"
trap 'dropdb --if-exists "$DB" >/dev/null 2>&1 || true' EXIT
run() { psql -X -q -t -A -o /dev/null -v ON_ERROR_STOP=1 -d "$DB" -f "$1" 2>&1 | sed -e "s/^psql:[^:]*:[0-9]*: //" -e "s/^NOTICE:  //"; }
run supabase/tests/00_local_supabase_stub.sql
for f in supabase/migrations/*.sql; do echo "== migration $f"; run "$f"; done
for f in supabase/tests/[0-9][0-9]_*.sql; do
  [ "$f" = supabase/tests/00_local_supabase_stub.sql ] && continue
  echo "== tests $f"; run "$f"
done
