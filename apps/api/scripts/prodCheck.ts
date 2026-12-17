/**
 * Weekly black-box check of what a player actually gets from prod (issue #543).
 *
 * Runs against the public surfaces only (no keys): API health, a downtown
 * search, the live sitemap, and an answer-quality sample of the top 20
 * venues a player sees around each of the 10 city centres. Exits 1 when any
 * gate fails and prints a markdown report on stdout, which the workflow
 * posts as an issue.
 *
 * Deliberately never calls GET /venues/:id/hours: that route can make a
 * billed Google Places call. Hours here are the stored hours only.
 *
 * Non-venue check (issue #569): every private venue the city searches
 * return is screened for signs it is not a place to play: a name the refine
 * rules deny, a rental-site link, or a parked / for-sale website (gated);
 * and an office-suite address (listed for review, not gated).
 *
 * Usage: bun scripts/prodCheck.ts
 * Thresholds come from env (see GATES below) so a forced-failure run can
 * prove the alerting path, e.g. MIN_SEARCH_TOTAL=999999.
 */

import { classifyName, isLodgingListing } from "./scrape/lib/refineClassifier.js";
import { isOfficeAddress, isParkedPage } from "./scrape/lib/venueSuspects.js";

const API = process.env.API_BASE ?? "https://api.getonside.ca";
const SITE = process.env.SITE_BASE ?? "https://getonside.ca";
const num = (k: string, d: number) => Number(process.env[k] ?? d);
const GATES = {
  minSearchTotal: num("MIN_SEARCH_TOTAL", 200),
  minSitemapUrls: num("MIN_SITEMAP_URLS", 300),
  // Billing is off on the Google project, so Google returns no photos and
  // coverage cannot be gated. What players must never see is a broken one.
  maxBrokenPhotos: num("MAX_BROKEN_PHOTOS", 0),
  maxDeadLinks: num("MAX_DEAD_LINKS", 0),
  maxNonVenues: num("MAX_NON_VENUES", 0),
};
const UA = "OnsideProdCheck/1.0 (+https://getonside.ca)";
const TOP = 20;
const RADIUS_KM = 15;

// Same centres as scripts/scrape/data/cities.yaml.
const CITIES: [string, number, number][] = [
  ["Hamilton", 43.2557, -79.8711],
  ["Burlington", 43.3255, -79.799],
  ["Oakville", 43.4675, -79.6877],
  ["Milton", 43.5183, -79.8774],
  ["Mississauga", 43.589, -79.6441],
  ["Brampton", 43.7315, -79.7624],
  ["Toronto", 43.6532, -79.3832],
  ["Vaughan", 43.8361, -79.4983],
  ["Markham", 43.8561, -79.337],
  ["Richmond Hill", 43.8828, -79.4403],
];

type Venue = {
  id: string;
  name: string;
  address?: string | null;
  venue_type: string;
  photos?: string[] | null;
  hours?: Record<string, string | null> | null;
};
type Row = { field: { booking_url?: string | null }; venue: Venue };

async function get(url: string, timeoutMs = 15000): Promise<Response | null> {
  try {
    return await fetch(url, {
      redirect: "follow",
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return null;
  }
}

const statusCache = new Map<string, Promise<number>>();
function status(url: string): Promise<number> {
  let p = statusCache.get(url);
  if (!p) {
    p = get(url).then((r) => {
      r?.body?.cancel().catch(() => {});
      return r?.status ?? 0;
    });
    statusCache.set(url, p);
  }
  return p;
}
// Status plus a parked-domain read of the page, one fetch per URL.
const pageCache = new Map<string, Promise<{ status: number; parked: boolean }>>();
function page(url: string): Promise<{ status: number; parked: boolean }> {
  let p = pageCache.get(url);
  if (!p) {
    p = get(url).then(async (r) => {
      if (!r) return { status: 0, parked: false };
      const text = await r.text().catch(() => "");
      return { status: r.status, parked: r.ok && isParkedPage(text) };
    });
    pageCache.set(url, p);
  }
  return p;
}
const ok = (s: number) => s >= 200 && s < 400;
// Only a definitive "gone" counts as dead. 403/429 are bot blocks and
// 0/5xx can be a blip; those are reported, not gated.
const dead = (s: number) => s === 404 || s === 410;

const failures: string[] = [];
const lines: string[] = [];
function gate(name: string, pass: boolean, detail: string) {
  lines.push(`| ${pass ? "pass" : "**FAIL**"} | ${name} | ${detail} |`);
  if (!pass) failures.push(name);
}

// 1. Health
const h = await get(`${API}/health`);
const hb = h
  ? ((await h.json().catch(() => null)) as { data?: { supabase?: string; redis?: string } } | null)
  : null;
gate(
  "API health",
  h?.status === 200 && hb?.data?.supabase === "ok",
  `HTTP ${h?.status ?? "no response"}, supabase ${hb?.data?.supabase ?? "?"}, redis ${hb?.data?.redis ?? "?"}`
);

// 2. Downtown search
const s = await get(`${API}/search/fields?lat=43.6532&lng=-79.3832&radius_km=20&limit=1`);
const sb = s ? ((await s.json().catch(() => null)) as { total?: number } | null) : null;
const total = Number(sb?.total ?? 0);
gate(
  "Downtown Toronto search",
  total >= GATES.minSearchTotal,
  `${total} fields within 20 km (min ${GATES.minSearchTotal})`
);

// 3. Sitemap
const sm = await get(`${SITE}/sitemap.xml`);
const smText = sm ? await sm.text() : "";
const smCount = (smText.match(/<loc>/g) ?? []).length;
gate(
  "Site sitemap",
  smCount >= GATES.minSitemapUrls,
  `${smCount} URLs (min ${GATES.minSitemapUrls})`
);

// 4. Answer quality: top 20 venues per city centre
const perCity: string[] = [];
const deadLinks: string[] = [];
const deadUrls = new Set<string>();
const brokenPhotos: string[] = [];
const softLinks: string[] = [];
let n = 0, photos = 0, hours = 0, bookable = 0;
const allVenues = new Map<string, { venue: Venue; urls: Set<string> }>();
for (const [city, lat, lng] of CITIES) {
  const r = await get(
    `${API}/search/fields?lat=${lat}&lng=${lng}&radius_km=${RADIUS_KM}&limit=200&sort=distance`,
    30000
  );
  const body = r ? ((await r.json().catch(() => null)) as { data?: Row[] } | null) : null;
  const venues = new Map<string, { venue: Venue; urls: Set<string> }>();
  for (const row of body?.data ?? []) {
    const e = venues.get(row.venue.id) ?? { venue: row.venue, urls: new Set<string>() };
    if (row.field.booking_url) e.urls.add(row.field.booking_url);
    venues.set(row.venue.id, e);
  }
  for (const e of venues.values()) allVenues.set(e.venue.id, e);
  const top = [...venues.values()].slice(0, TOP);
  let cPhoto = 0, cHours = 0, cBook = 0;
  await Promise.all(
    top.map(async ({ venue, urls }) => {
      const photoStatus = venue.photos?.[0] ? await status(venue.photos[0]) : null;
      const photo = photoStatus !== null && ok(photoStatus);
      if (photoStatus !== null && !photo) brokenPhotos.push(`${venue.name} -> ${photoStatus || "no response"}`);
      const linkStatuses = await Promise.all([...urls].map(async (u) => [u, (await page(u)).status] as const));
      for (const [u, st] of linkStatuses) {
        if (dead(st)) {
          deadUrls.add(u);
          deadLinks.push(`${venue.name}: ${u} -> ${st}`);
        }
        else if (!ok(st)) softLinks.push(`${venue.name}: ${u} -> ${st || "no response"}`);
      }
      const hasHours = !!venue.hours && Object.values(venue.hours).some(Boolean);
      const canAct =
        venue.venue_type === "public_park" || linkStatuses.some(([, st]) => !dead(st));
      cPhoto += +photo;
      cHours += +hasHours;
      cBook += +canAct;
    })
  );
  n += top.length;
  photos += cPhoto;
  hours += cHours;
  bookable += cBook;
  perCity.push(`| ${city} | ${top.length} | ${cPhoto} | ${cBook} | ${cHours} |`);
}
const pct = (x: number) => (n ? Math.round((100 * x) / n) : 0);
const brokenUnique = [...new Set(brokenPhotos)];
gate(
  "Top-20 broken photos",
  n > 0 && brokenUnique.length <= GATES.maxBrokenPhotos,
  `${brokenUnique.length} venues with a stored photo that does not load (max ${GATES.maxBrokenPhotos}); ${photos}/${n} have a photo that loads`
);
gate(
  "Top-20 dead booking links",
  deadUrls.size <= GATES.maxDeadLinks,
  `${deadUrls.size} distinct URLs returning 404/410 (max ${GATES.maxDeadLinks})`
);

// 5. Non-venues among every private venue the searches returned (#569).
const nonVenues: string[] = [];
const officeReview: string[] = [];
await Promise.all(
  [...allVenues.values()]
    .filter(({ venue }) => venue.venue_type !== "public_park")
    .map(async ({ venue, urls }) => {
      const label = `${venue.name} (${venue.address ?? "no address"})`;
      const why: string[] = [];
      if (classifyName(venue.name) === "deny") why.push("name reads as a store, office, rental or other sport");
      if (isLodgingListing([...urls])) why.push("links to a rental site");
      for (const u of urls) if ((await page(u)).parked) why.push(`website is parked or for sale (${u})`);
      if (why.length) nonVenues.push(`${label}: ${why.join("; ")}`);
      else if (isOfficeAddress(venue.address)) officeReview.push(label);
    })
);
gate(
  "Non-venues in results",
  nonVenues.length <= GATES.maxNonVenues,
  `${nonVenues.length} private venues that look like stores, rentals, offices or dead businesses (max ${GATES.maxNonVenues}); ${allVenues.size} venues screened`
);

const unique = (xs: string[]) => [...new Set(xs)].sort();
const out = [
  `## Onside prod check: ${failures.length ? `${failures.length} gate(s) failing` : "all gates pass"}`,
  "",
  "| Result | Gate | Detail |",
  "|---|---|---|",
  ...lines,
  "",
  `### Top ${TOP} venues per city centre (${RADIUS_KM} km)`,
  "",
  "Informational. Hours are stored hours only; private venues may still show live Google hours in the app.",
  "",
  "| City | Venues | Photo loads | Bookable or public park | Stored hours |",
  "|---|---|---|---|---|",
  ...perCity,
  `| **All** | ${n} | ${photos} (${pct(photos)}%) | ${bookable} (${pct(bookable)}%) | ${hours} (${pct(hours)}%) |`,
];
if (brokenUnique.length)
  out.push("", "### Broken photos (run prunePhotos.ts --apply)", "", ...unique(brokenUnique).map((l) => `- ${l}`));
if (deadLinks.length) out.push("", "### Dead booking links (404/410)", "", ...unique(deadLinks).map((l) => `- ${l}`));
if (softLinks.length)
  out.push("", "### Links that block bots or did not answer (not gated)", "", ...unique(softLinks).map((l) => `- ${l}`));
if (nonVenues.length)
  out.push(
    "",
    "### Non-venues in results (hide via refine.ts DENYLIST, with the evidence)",
    "",
    ...unique(nonVenues).map((l) => `- ${l}`)
  );
if (officeReview.length)
  out.push(
    "",
    "### Office or suite addresses to review (not gated: may be a real upstairs facility)",
    "",
    ...unique(officeReview).map((l) => `- ${l}`)
  );
if (failures.length)
  out.push(
    "",
    "If everything is failing at once, start with onside-failure-archaeology incident 20 (paused Supabase, missing Fly app, disabled scrape)."
  );
console.log(out.join("\n"));
process.exit(failures.length ? 1 : 0);
