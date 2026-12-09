/**
 * Prod latency profile of the proximity search. Read-only. Usage, from apps/api:
 *
 *   bun scripts/bench/searchLatency.ts [runs=40]
 *
 * Three paths, same query shape the app sends (20 km, sort=distance, limit 50):
 *   1. API cache miss: coordinates jittered per run, so the Redis key is new.
 *   2. API cache hit: one fixed coordinate, warmed first (30 s TTL).
 *   3. RPC direct: PostgREST `search_fields` with the anon key, skipping Fly
 *      and Redis, which isolates database plus Supabase network time.
 * The API allows 60 requests a minute per client IP, so runs are paced at two
 * API calls every 2.2 s to stay under it. Database execution time and scaling
 * come from scripts/bench/searchScaling.sh (local PostGIS), not from here.
 */
import "dotenv/config";

export {};

const API = process.env.API_BASE ?? "https://api.getonside.ca";
const SUPABASE_URL = process.env.SUPABASE_URL;
const ANON = process.env.SUPABASE_ANON_KEY;
const RUNS = Number(process.argv[2] ?? 40);
const LAT = 43.6532, LNG = -79.3832;

async function time(fn: () => Promise<Response>): Promise<number> {
  const t = performance.now();
  const r = await fn();
  await r.arrayBuffer();
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return performance.now() - t;
}

function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? NaN;
  return { n: s.length, p50: Math.round(q(0.5)), p95: Math.round(q(0.95)), max: Math.round(q(1)) };
}

const search = (lat: number, lng: number) =>
  fetch(`${API}/search/fields?lat=${lat}&lng=${lng}&radius_km=20&sort=distance&limit=50`);

// Warm DNS/TLS and the fixed-coordinate cache entry.
await time(() => search(LAT, LNG));

const miss: number[] = [], hit: number[] = [], rpc: number[] = [];
for (let i = 0; i < RUNS; i++) {
  if (i > 0) await new Promise((r) => setTimeout(r, 2200));
  const j = () => (Math.random() - 0.5) * 0.02; // about +-1 km
  miss.push(await time(() => search(LAT + j(), LNG + j())));
  hit.push(await time(() => search(LAT, LNG)));
  if (SUPABASE_URL && ANON) {
    rpc.push(
      await time(() =>
        fetch(`${SUPABASE_URL}/rest/v1/rpc/search_fields`, {
          method: "POST",
          headers: { apikey: ANON, Authorization: `Bearer ${ANON}`, "Content-Type": "application/json" },
          body: JSON.stringify({ p_lat: LAT + j(), p_lng: LNG + j(), p_radius_meters: 20000, p_sort: "distance", p_limit: 50 }),
        })
      )
    );
  }
}
console.table({ "API cache miss": stats(miss), "API cache hit": stats(hit), "RPC direct": stats(rpc) });
