/**
 * Pair stored fields with freshly scraped ones when a source changes its
 * field ids but not its venue ids (Mississauga, #557). Pure, so it is
 * tested without a database.
 *
 * Within one venue, a stored field whose id the source no longer emits is
 * paired with a scraped field whose id is not stored yet: first by exact
 * normalized name and size, then by size alone. Fields in one park with the
 * same name and size are interchangeable, so which of them pairs with which
 * does not matter.
 */

export type StoredField = { id: string; venueKey: string; externalId: string; name: string; size: string };
export type FreshField = { venueKey: string; externalId: string; name: string; size: string };
export type FieldPair = { id: string; from: string; to: string; venueKey: string };

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export function pairFields(
  stored: StoredField[],
  fresh: FreshField[]
): { pairs: FieldPair[]; unmatchedStored: StoredField[]; unmatchedFresh: FreshField[] } {
  const storedIds = new Set(stored.map((s) => s.externalId));
  const freshIds = new Set(fresh.map((f) => f.externalId));
  const oldOnly = stored.filter((s) => !freshIds.has(s.externalId));
  const newOnly = fresh.filter((f) => !storedIds.has(f.externalId));

  const byVenue = new Map<string, FreshField[]>();
  for (const f of newOnly) {
    const list = byVenue.get(f.venueKey) ?? [];
    list.push(f);
    byVenue.set(f.venueKey, list);
  }
  for (const list of byVenue.values()) list.sort((a, b) => a.externalId.localeCompare(b.externalId));

  const pairs: FieldPair[] = [];
  const unmatchedStored: StoredField[] = [];
  const sortedOld = [...oldOnly].sort((a, b) => a.externalId.localeCompare(b.externalId));

  const take = (s: StoredField, match: (f: FreshField) => boolean): boolean => {
    const list = byVenue.get(s.venueKey) ?? [];
    const i = list.findIndex(match);
    if (i < 0) return false;
    const [f] = list.splice(i, 1);
    pairs.push({ id: s.id, from: s.externalId, to: f!.externalId, venueKey: s.venueKey });
    return true;
  };

  const leftover: StoredField[] = [];
  for (const s of sortedOld) {
    if (!take(s, (f) => norm(f.name) === norm(s.name) && f.size === s.size)) leftover.push(s);
  }
  for (const s of leftover) {
    if (!take(s, (f) => f.size === s.size)) unmatchedStored.push(s);
  }
  const unmatchedFresh = [...byVenue.values()].flat();
  return { pairs, unmatchedStored, unmatchedFresh };
}
