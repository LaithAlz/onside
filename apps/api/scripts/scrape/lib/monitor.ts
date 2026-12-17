/**
 * Scrape-run monitoring — the pure, unit-tested half of run.ts's
 * per-source summary + zero-rows guard (docs/scraping.md §4.5).
 *
 * Two failure modes this guards against:
 *   1. One adapter throwing shouldn't kill the rest of an `all` run —
 *      run.ts catches per-source and records `fetched: null` here.
 *   2. A source silently going empty (portal schema change) looks like a
 *      green run unless something compares today's count against history.
 */

export type SourceRunResult = {
  source: string;
  /** venues the adapter returned; null = adapter threw */
  fetched: number | null;
  venuesUpserted: number;
  fieldsUpserted: number;
  error?: string;
  /** Parts of the source that failed while the rest succeeded (#565). */
  partial?: string[];
};

/** Sources must have at least this many pre-existing active venues before
 *  an empty fetch counts as a regression (brand-new/expected-empty sources
 *  — e.g. playtomic in the GTA today — never trip it). */
export const ZERO_GUARD_MIN = 5;

/** Count active venues per source prefix ("osm:way/1" -> "osm"). */
export function sourcePrefixCounts(externalIds: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const id of externalIds) {
    const i = id.indexOf(":");
    const prefix = i === -1 ? id : id.slice(0, i);
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  return counts;
}

/** Sources whose adapter returned [] while the DB already holds >= min
 *  active venues for that prefix. Adapter errors (fetched === null) are NOT
 *  zero-regressions — they're already surfaced as errors. */
export function zeroRegressions(
  results: SourceRunResult[],
  priorCounts: Map<string, number>,
  min: number = ZERO_GUARD_MIN
): SourceRunResult[] {
  return results.filter(
    (r) => r.fetched === 0 && (priorCounts.get(r.source) ?? 0) >= min
  );
}

/**
 * Sources whose adapter fetched rows but persisted none. upsertVenue warns
 * and continues per row (deliberate, one bad row shouldn't kill a source),
 * which means a SYSTEMIC write failure — missing column after a lagging
 * migration, an RLS change — would otherwise exit 0 looking healthy while
 * writing nothing.
 */
export function writeFailures(results: SourceRunResult[]): SourceRunResult[] {
  return results.filter(
    (r) => r.fetched !== null && r.fetched > 0 && r.venuesUpserted === 0
  );
}

/**
 * Retiring venues a source stopped returning (#561). The upsert only ever
 * sets is_active true, so a row the source dropped (a closed business, an
 * OSM pitch that lost its name tag, a park the city no longer lists as
 * soccer) stayed visible forever. After a source runs cleanly, its active
 * venues not returned in RETIRE_AFTER_DAYS are soft-deactivated. Reversible:
 * if the source returns the row again, the upsert reactivates it.
 */
export const RETIRE_AFTER_DAYS = 28;

/** A stale set larger than this share of the source's active venues is not
 *  retired: that looks like a partial fetch or a source change, not churn. */
export const RETIRE_MAX_SHARE = 0.25;

/**
 * Sources that return their COMPLETE set every run, so "not returned" means
 * "no longer listed". Google is not one: Text Search returns a ranked sample
 * per query, and on 2026-12-09 it skipped real, open venues (360 Soccer
 * Centre, Telus Dome) that it had returned before. Absence there is not
 * evidence of closure.
 */
export const EXHAUSTIVE_SOURCES: ReadonlySet<string> = new Set([
  "osm",
  "manual",
  "toronto",
  "mississauga",
  "brampton",
]);

export type RetireDecision =
  | { retire: true }
  | { retire: false; reason: string };

/**
 * Whether this run may retire `staleCount` of a source's `activeCount`
 * venues. Only an exhaustive source's clean run counts: the adapter
 * returned rows and wrote them.
 */
export function retireDecision(
  r: SourceRunResult,
  activeCount: number,
  staleCount: number,
  maxShare: number = RETIRE_MAX_SHARE
): RetireDecision {
  if (!EXHAUSTIVE_SOURCES.has(r.source)) {
    return { retire: false, reason: "source is a sample, not a full listing" };
  }
  if (r.fetched === null) return { retire: false, reason: "source failed" };
  if (r.partial && r.partial.length > 0) {
    return { retire: false, reason: `partial fetch (${r.partial.join(", ")} failed)` };
  }
  if (r.fetched === 0 || r.venuesUpserted === 0) {
    return { retire: false, reason: "source returned or wrote nothing" };
  }
  if (staleCount === 0) return { retire: false, reason: "nothing stale" };
  if (staleCount > activeCount * maxShare) {
    return {
      retire: false,
      reason: `${staleCount} of ${activeCount} active would retire (over ${Math.round(maxShare * 100)}%), needs a human`,
    };
  }
  return { retire: true };
}

/** Sources that ran but lost part of their fetch (#565): an OSM city whose
 *  Overpass call failed is caught inside the adapter, so without this a run
 *  missing half the cities exited 0. */
export function partialFetches(results: SourceRunResult[]): SourceRunResult[] {
  return results.filter((r) => r.fetched !== null && (r.partial?.length ?? 0) > 0);
}
