/**
 * One-time: move stored Mississauga field ids onto the new CITY_POI keys
 * (#557). Usage, from apps/api:
 *
 *   bun scripts/scrape/remapMississaugaFields.ts          # dry run
 *   bun scripts/scrape/remapMississaugaFields.ts --apply  # rewrite external_id
 *
 * The source switched layers: park (venue) ids are unchanged, field ids went
 * from the old layer's OBJECTID to GISKEY. Without this, the next scrape adds
 * every field again under its park while the old rows stay active, so each
 * park would show its fields twice. Only external_id changes; the row id,
 * and so anything that points at the field, stays.
 *
 * Stored fields with no counterpart in the live layer (the city removed or
 * resized them) are soft-deactivated on --apply: the city's layer is the
 * authority on its own fields, and nothing else ever retires a field the
 * source stops listing. Never deleted. Re-running after --apply finds
 * nothing to do.
 *
 * Auth: SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY from env.
 */

import "dotenv/config";

import { createClient } from "@supabase/supabase-js";

import { pairFields, type FreshField, type StoredField } from "./lib/fieldRemap";
import { mississaugaAdapter } from "./sources/mississauga";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error("[remap] Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in env");
  process.exit(1);
}
const apply = process.argv.includes("--apply");
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function main() {
  const venues = await mississaugaAdapter.run();
  const fresh: FreshField[] = venues.flatMap((v) =>
    v.fields.map((f) => ({ venueKey: v.externalId, externalId: f.externalId, name: f.name, size: f.size }))
  );
  console.log(`[remap] live layer: ${venues.length} parks, ${fresh.length} fields`);

  const { data, error } = await supabase
    .from("fields")
    .select("id, external_id, name, size, venues!inner(external_id)")
    .like("external_id", "mississauga:field-%")
    .eq("is_active", true)
    .limit(5000);
  if (error) throw new Error(`fields query failed: ${error.message}`);
  const stored: StoredField[] = (data ?? []).map((r) => {
    const venue = r.venues as unknown as { external_id: string };
    return {
      id: r.id as string,
      externalId: r.external_id as string,
      name: r.name as string,
      size: r.size as string,
      venueKey: venue.external_id,
    };
  });
  console.log(`[remap] stored: ${stored.length} fields`);

  const { pairs, unmatchedStored, unmatchedFresh } = pairFields(stored, fresh);
  console.log(`[remap] ${pairs.length} to rewrite, ${unmatchedStored.length} stored without a live match, ${unmatchedFresh.length} live fields that will be new`);
  for (const s of unmatchedStored) console.log(`  stored only: ${s.venueKey} ${s.externalId} "${s.name}" ${s.size}`);
  for (const f of unmatchedFresh) console.log(`  live only:   ${f.venueKey} ${f.externalId} "${f.name}" ${f.size}`);

  if (!apply) {
    for (const p of pairs.slice(0, 5)) console.log(`  e.g. ${p.from} -> ${p.to} (${p.venueKey})`);
    console.log("[remap] dry run: pass --apply to rewrite");
    return;
  }
  let done = 0;
  for (const p of pairs) {
    const { error: upErr } = await supabase.from("fields").update({ external_id: p.to }).eq("id", p.id);
    if (upErr) console.warn(`[remap] ${p.from} -> ${p.to} failed: ${upErr.message}`);
    else done++;
  }
  console.log(`[remap] rewrote ${done}/${pairs.length}`);
  let retired = 0;
  for (const s of unmatchedStored) {
    const { error: offErr } = await supabase.from("fields").update({ is_active: false }).eq("id", s.id);
    if (offErr) console.warn(`[remap] deactivate ${s.externalId} failed: ${offErr.message}`);
    else retired++;
  }
  console.log(`[remap] deactivated ${retired}/${unmatchedStored.length} fields the city no longer lists`);
  if (done < pairs.length || retired < unmatchedStored.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
