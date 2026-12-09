#!/usr/bin/env bash
# Scaling profile for the proximity search (issue #555). Local only: starts a
# throwaway PostGIS container, loads the minimal schema plus the REAL
# search_fields body from the latest migration that defines it, then times a
# downtown search at several catalog sizes, with and without the GIST index.
#
#   apps/api/scripts/bench/searchScaling.sh            # 600 6000 60000 600000
#   apps/api/scripts/bench/searchScaling.sh 600 6000   # chosen sizes
#   SHOW_PLANS=true apps/api/scripts/bench/searchScaling.sh 6000  # plus EXPLAIN ANALYZE
set -euo pipefail
cd "$(dirname "$0")"
ROOT=$(cd ../../../.. && pwd)
SIZES=${*:-600 6000 60000 600000}
NAME=onside-search-bench
# imresamu/postgis is the multi-arch build of postgis/postgis; the official
# image is amd64-only and runs emulated (slower, skewed timings) on Apple silicon.
IMAGE=imresamu/postgis:16-3.4

docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --rm --name "$NAME" -e POSTGRES_PASSWORD=bench "$IMAGE" >/dev/null
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
until docker exec "$NAME" pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1; do sleep 1; done
sleep 2
PSQL=(docker exec -i "$NAME" psql -U postgres -q -X)

MIG=$(grep -l "create or replace function search_fields" "$ROOT"/supabase/migrations/*.sql | sort | tail -1)
{
  cat <<'SQL'
create extension if not exists postgis;
create type field_surface as enum ('turf', 'grass', 'concrete', 'indoor');
create type field_size as enum ('5v5', '7v7', '11v11', 'futsal', '3v3');
create type venue_type as enum ('public_park', 'private', 'community_centre');
create type integration_type as enum ('none');
create table venues (
  id uuid primary key, name text not null, lat float8, lng float8, address text,
  photos text[] not null default '{}', venue_type venue_type, hours jsonb,
  is_active boolean not null default true, location geography(Point, 4326));
create index venues_active_idx on venues (is_active) where is_active;
create table fields (
  id uuid primary key, venue_id uuid not null references venues(id), name text,
  surface field_surface, size field_size, price_per_hour numeric, booking_url text,
  booking_platform integration_type not null default 'none',
  is_active boolean not null default true, created_at timestamptz not null default now());
create index fields_venue_idx on fields (venue_id);
create index fields_active_idx on fields (is_active) where is_active;
SQL
  echo "-- search_fields from $(basename "$MIG")"
  sed -n '/create or replace function search_fields(/,/^\$\$;/p' "$MIG"
} | "${PSQL[@]}" -v ON_ERROR_STOP=1 >/dev/null

echo "search_fields from $(basename "$MIG"); downtown Toronto, 20 km, sort=distance, limit 50"
for n in $SIZES; do
  "${PSQL[@]}" -v n_venues="$n" -v show_plans="${SHOW_PLANS:-false}" < searchScaling.sql
done
