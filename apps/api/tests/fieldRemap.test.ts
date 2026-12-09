import { describe, expect, test } from "bun:test";

import { pairFields, type FreshField, type StoredField } from "../scripts/scrape/lib/fieldRemap";

const st = (id: string, venueKey: string, externalId: string, name: string, size: string): StoredField => ({ id, venueKey, externalId, name, size });
const fr = (venueKey: string, externalId: string, name: string, size: string): FreshField => ({ venueKey, externalId, name, size });

describe("pairFields", () => {
  test("pairs by normalized name and size within the same venue", () => {
    const { pairs, unmatchedStored, unmatchedFresh } = pairFields(
      [st("a", "v1", "m:field-1", "11 V 11", "11v11"), st("b", "v1", "m:field-2", "7v7", "7v7")],
      [fr("v1", "m:field-900", "7v7", "7v7"), fr("v1", "m:field-901", "11v11", "11v11")]
    );
    expect(pairs).toEqual([
      { id: "a", from: "m:field-1", to: "m:field-901", venueKey: "v1" },
      { id: "b", from: "m:field-2", to: "m:field-900", venueKey: "v1" },
    ]);
    expect(unmatchedStored).toEqual([]);
    expect(unmatchedFresh).toEqual([]);
  });

  test("falls back to size when the name changed", () => {
    const { pairs } = pairFields([st("a", "v1", "m:field-1", "11v11 West", "11v11")], [fr("v1", "m:field-9", "11v11", "11v11")]);
    expect(pairs.map((p) => p.to)).toEqual(["m:field-9"]);
  });

  test("never pairs across venues or sizes", () => {
    const { pairs, unmatchedStored, unmatchedFresh } = pairFields(
      [st("a", "v1", "m:field-1", "11v11", "11v11")],
      [fr("v2", "m:field-9", "11v11", "11v11"), fr("v1", "m:field-8", "7v7", "7v7")]
    );
    expect(pairs).toEqual([]);
    expect(unmatchedStored.map((s) => s.id)).toEqual(["a"]);
    expect(unmatchedFresh.map((f) => f.externalId).sort()).toEqual(["m:field-8", "m:field-9"]);
  });

  test("ids already in place are left alone, so a second run is a no-op", () => {
    const { pairs, unmatchedStored, unmatchedFresh } = pairFields(
      [st("a", "v1", "m:field-9", "11v11", "11v11")],
      [fr("v1", "m:field-9", "11v11", "11v11")]
    );
    expect([pairs, unmatchedStored, unmatchedFresh]).toEqual([[], [], []]);
  });
});
