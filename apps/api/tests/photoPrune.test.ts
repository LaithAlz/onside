import { describe, expect, it } from "bun:test";

import { isGonePhotoStatus, keepLivePhotos } from "../scripts/scrape/lib/photoPrune";

describe("isGonePhotoStatus", () => {
  it("treats expired and missing photos as gone", () => {
    for (const s of [401, 403, 404, 410]) expect(isGonePhotoStatus(s)).toBe(true);
  });

  it("keeps photos on success or possibly transient failures", () => {
    for (const s of [200, 304, 0, 429, 500, 503]) expect(isGonePhotoStatus(s)).toBe(false);
  });
});

describe("keepLivePhotos", () => {
  it("drops gone photos and keeps attributions aligned", () => {
    expect(
      keepLivePhotos(["a", "b", "c"], ["A", "B", "C"], [403, 200, 404])
    ).toEqual({ photos: ["b"], attributions: ["B"] });
  });

  it("returns empty arrays when every photo is gone", () => {
    expect(keepLivePhotos(["a"], ["A"], [403])).toEqual({ photos: [], attributions: [] });
  });

  it("fills a missing attribution rather than shifting the rest", () => {
    expect(keepLivePhotos(["a", "b"], ["A"], [200, 200])).toEqual({
      photos: ["a", "b"],
      attributions: ["A", "Photo via Google"],
    });
  });
});
