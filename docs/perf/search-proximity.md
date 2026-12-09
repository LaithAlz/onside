# Proximity search profile

Issue #555, measured 2026-12-09. Everything here is reproducible with the two
commands below; rerun them before quoting a number.

```sh
cd apps/api
bun scripts/bench/searchLatency.ts 40        # prod, read-only, about 90 s
scripts/bench/searchScaling.sh               # local PostGIS container, about 2 min
```

## 1. Production: where a search's time goes

`searchLatency.ts`, 40 runs each from a home connection in the GTA, downtown
Toronto, 20 km, sort by distance, 50 results. Prod catalog: 623 active
venues, 933 fields.

| Path | p50 | p95 | max |
|---|---|---|---|
| API, Redis cache miss | 208 ms | 409 ms | 775 ms |
| API, Redis cache hit | 68 ms | 201 ms | 217 ms |
| `search_fields` RPC called directly (skips Fly and Redis) | 111 ms | 308 ms | 503 ms |

Splitting the direct RPC: a trivial one-row PostgREST read over the same
path has a p50 of 87 ms; `search_fields` is 100 ms. So the query itself costs
about 13 ms at prod size. Fly's own logs show about 145 ms of server time on a
miss and under 1 ms on a hit.

**Finding:** the database work is small. The cost is distance: the API runs
on Fly in Toronto (yyz) and Supabase is in us-west-2 (Oregon), so every cache
miss crosses the continent. The 30 s search cache meant almost every real
search was a miss.

**Change:** search results are cached for 10 minutes (the catalog only
changes on the weekly scrape), so repeat searches in an area take the 68 ms
path instead of the 208 ms one. Not done: moving the API next to the database
(a Seattle region would trade about 60 ms on every request, hits included, for
the saving on misses) or moving the database to ca-central-1 (a project
migration). Revisit if traffic grows enough for misses to matter.

## 2. Database: how `search_fields` scales

`searchScaling.sh` loads the real `search_fields` body from the latest
migration that defines it (027) into a throwaway PostGIS 16 / 3.4 container
(native arm64), builds a synthetic catalog clustered around the same 10 city
centres the app serves, and times the downtown search: median of 15 runs
after 3 warm-ups, the same data with and without the `venues_location_gix`
GIST index.

| Venues | Fields | Fields matched (20 km) | With GIST | Without GIST |
|---|---|---|---|---|
| 600 | 900 | 207 | 5.7 ms | 7.4 ms |
| 6,000 | 9,000 | 2,025 | 45 ms | 42 ms |
| 60,000 | 90,000 | 20,808 | 330 ms | 327 ms |
| 600,000 | 900,000 | 208,859 | 2,405 ms | 2,578 ms |

**Finding:** the GIST index is used (bitmap index scan on
`venues_location_gix`; run with `SHOW_PLANS=true` to see it) but barely
changes the total. Time grows with the number of fields inside the radius,
about 11 ms per 1,000 matches, because the function computes the distance to
every match, sorts all of them, counts all of them for `total`, and
materialises the full rows in a CTE that both the page and the count read,
all to return 50. At 60,000 venues the separate parts (count about 80 ms,
full sort to the top 50 about 110 ms) add up to well under the function's
330 ms, so the CTE shape is the overhead.

**Decision:** no SQL change now. Even at 10x today's catalog the query is
about 45 ms, below the 87 ms network floor. If the catalog grows past about
20,000 fields inside a typical radius: page with a KNN (`<->`) nearest-first
query over venues, compute `total` with a plain count (or cap it), and only
build rows for the page.

## 3. Bug found while profiling

Over the rate limit (60 requests a minute per client IP), the API answered
`500 internal server error` instead of `429`: `@fastify/rate-limit` throws
whatever `errorResponseBuilder` returns, and the global error handler turned
the plain object into a 500. Fixed by returning an `ApiError(429)`
(`src/lib/errorHandler.ts`); `tests/rateLimit.test.ts` drives a real Fastify
app past the limit and checks the 429, the `RATE_LIMITED` code and the
`retry-after` header. The previous builder fails the same setup with a 500.
