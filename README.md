# OnSide

A soccer field finding app for the Greater Toronto Area, live on the iOS App Store at [getonside.ca](https://getonside.ca). Built and shipped solo; 12 registered accounts as of December 2026.

Players open the app and find soccer fields near them. The backend answers "what is within X km of me" with a PostGIS radius search over venues that a weekly pipeline scrapes from municipal open data, OpenStreetMap, operator sites and Google Places, then dedupes and cleans.

## Stack

- **API:** Fastify (TypeScript), deployed with Docker on Fly
- **Database:** Postgres + PostGIS via Supabase, with row-level security and a spatial index for radius search
- **Caching:** Redis (Upstash), best-effort: the API serves uncached when it is down
- **Data pipeline:** weekly GitHub Actions scrape (Bun) that upserts, refines, enriches photos (skipped while Google billing is off), clears expired photos and dedupes
- **Mobile:** Expo / React Native, with Google and Apple sign-in
- **Site:** Next.js marketing and SEO site
- **CI:** GitHub Actions on every pull request: typecheck, lint, tests, and migration validation
- **Analytics:** PostHog
- **Monitoring:** a weekly GitHub Actions prod check (API health, search, sitemap, broken-photo and dead-link sample) that opens an issue when a gate fails. The app has Sentry wired in but no DSN configured yet, so crash reporting is off

## Project layout

A monorepo. Each top-level folder is one self-contained project:

```
.
├── apps/api/         # Fastify API + scrape/seed scripts + Fly/Docker deploy
│   ├── src/          #   server, routes, lib, queries
│   ├── scripts/      #   seed.ts + scrape/ pipeline
│   ├── types/        #   generated Supabase types
│   └── package.json
├── fieldstack-app/   # Expo / React Native mobile app
├── site/             # Next.js marketing + SEO site
├── supabase/         # shared DB: migrations, config, seed
└── docs/             # architecture, deploy, scraping, business plan
```

> Backend commands run from `apps/api/` with Bun. The Supabase project lives at the repo
> root, so the `db:*` scripts pass `--workdir ../..` to reach it for you.

## Database

### Setup: local

You need the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started) and Docker.

```bash
cd apps/api

# 1. Install deps
bun install

# 2. Boot the local stack (Postgres, PostgREST, Studio, etc.)
bun run db:start

# 3. Apply the migrations
bun run db:reset               # wipes + re-applies every migration in supabase/migrations

# 4. Configure env
cp .env.example .env
# Paste the `service_role key` printed by `db:start` into .env

# 5. Seed (local only: seed.ts refuses any non-local SUPABASE_URL)
bun run seed
```

Studio is at <http://127.0.0.1:54323> after `supabase start`.

### Setup: remote (linked Supabase project)

```bash
cd apps/api
npx supabase login
npx supabase link --project-ref <your-project-ref> --workdir ../..
bun run db:push                # applies migrations to the remote DB
```

Never seed a remote project: `seed.ts` wipes the catalog tables. Production data comes
from the scrape pipeline (`bun run scrape`, run weekly by `.github/workflows/scrape.yml`).

### Re-generating types

`apps/api/types/database.ts` is committed by hand to keep the repo usable without the CLI installed. To regenerate from the live schema (from `apps/api/`):

```bash
bun run db:types               # against local stack
bun run db:types:remote        # against the linked remote project
```

## Schema notes

- **`venues.location`** is a `geography(Point, 4326)` populated by the `venues_sync_location` trigger from `lat` / `lng`. Don't write to it directly; set the lat/lng floats and the trigger handles the rest. There's a GIST index so `ST_DWithin` is fast.
- **RLS** is on. `operators`, `venues`, `fields` are publicly readable (active rows only for venues/fields). `waitlist` accepts inserts from anon but reads are service-role only.
- **Enums** (`integration_type`, `field_surface`, `field_size`) live in the DB; updating them later means an `ALTER TYPE … ADD VALUE` migration.

### Example: venues within 5 km

```sql
select v.name, v.address,
       st_distance(v.location, st_makepoint(-79.3832, 43.6532)::geography) as meters
from venues v
where st_dwithin(
  v.location,
  st_makepoint(-79.3832, 43.6532)::geography,  -- (lng, lat) of downtown Toronto
  5000
)
  and v.is_active
order by meters;
```

From the JS client, the same radius search the API runs (`search_fields`, which also
filters by surface, size, venue type and price, and returns each field with its venue):

```ts
const { data } = await supabase.rpc("search_fields", {
  p_lat: lat,
  p_lng: lng,
  p_radius_meters: 5000,
});
```

## Local seed data

For local development only. 15 real GTA venues, mix of municipal and private:

| City         | Venues |
|--------------|-------:|
| Toronto      | 7      |
| Mississauga  | 5      |
| Brampton     | 3      |

Coordinates are approximate and pricing is illustrative. Production data comes from the scrape pipeline, not from this seed.
