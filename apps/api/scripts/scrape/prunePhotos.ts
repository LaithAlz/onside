/**
 * Clear expired venue photos. Usage, from apps/api:
 *
 *   bun scripts/scrape/prunePhotos.ts          # dry run: report what is dead
 *   bun scripts/scrape/prunePhotos.ts --apply  # remove dead photos from the rows
 *
 * Fetches every stored photo URI (no Google API call, so free and outside the
 * Places quota) and drops the ones that are gone for good (401/403/404/410).
 * A venue left with no photos falls back to the satellite hero in the app and
 * shows no photo block on the site, instead of a "Photo unavailable" box or a
 * broken image. Runs weekly in scrape.yml after enrichPhotos.
 *
 * Auth: SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY from env.
 */

import "dotenv/config";

import { createClient } from "@supabase/supabase-js";

import { keepLivePhotos } from "./lib/photoPrune";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error("[prune-photos] Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in env");
  process.exit(1);
}
const apply = process.argv.includes("--apply");
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

type Row = { id: string; name: string; photos: string[]; photo_attributions: string[] | null };

async function photoStatus(url: string): Promise<number> {
  try {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(12000) });
    res.body?.cancel().catch(() => {});
    return res.status;
  } catch {
    return 0; // network error or timeout: unknown, so the photo is kept
  }
}

const rows: Row[] = [];
for (let from = 0; ; from += 1000) {
  const { data, error } = await supabase
    .from("venues")
    .select("id, name, photos, photo_attributions")
    .eq("is_active", true)
    .neq("photos", "{}")
    .order("name")
    .range(from, from + 999);
  if (error) {
    console.error("[prune-photos] venue fetch failed:", error.message);
    process.exit(1);
  }
  rows.push(...((data ?? []) as Row[]));
  if (!data || data.length < 1000) break;
}

let checked = 0, dead = 0, venuesChanged = 0, venuesCleared = 0;
for (const v of rows) {
  const statuses = await Promise.all(v.photos.map(photoStatus));
  checked += v.photos.length;
  const kept = keepLivePhotos(v.photos, v.photo_attributions ?? [], statuses);
  const removed = v.photos.length - kept.photos.length;
  if (removed === 0) continue;
  dead += removed;
  venuesChanged++;
  if (kept.photos.length === 0) venuesCleared++;
  console.log(`  ${apply ? "✓" : "·"} ${v.name}: ${removed} of ${v.photos.length} photos gone (${statuses.join(", ")})`);
  if (apply) {
    const { error } = await supabase
      .from("venues")
      .update({ photos: kept.photos, photo_attributions: kept.attributions })
      .eq("id", v.id);
    if (error) {
      console.error(`[prune-photos] update failed for ${v.name}:`, error.message);
      process.exit(1);
    }
  }
}

console.log(
  `[prune-photos] ${apply ? "applied" : "dry run"}: ${rows.length} venues with photos, ${checked} photos checked, ${dead} gone, ${venuesChanged} venues ${apply ? "updated" : "would change"} (${venuesCleared} left with none, satellite fallback)`
);
if (!apply && venuesChanged) console.log("[prune-photos] re-run with --apply to write");
