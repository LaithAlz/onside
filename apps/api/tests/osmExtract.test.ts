import { describe, expect, test } from "bun:test";

import { decodeId, elementsInCity, matchesSoccerQuery, parseExtract, pointInPolygons } from "../scripts/scrape/lib/osmExtract";

// A 10x10 square city with a 2x2 hole (an enclave of another city).
const square = [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]];
const line = (o: object) => "\x1e" + JSON.stringify(o);

const seq = [
  line({ type: "Feature", id: "a85", properties: { boundary: "administrative", name: "Testville" }, geometry: { type: "MultiPolygon", coordinates: [square] } }),
  line({ type: "Feature", id: "a2", properties: { leisure: "pitch", sport: "soccer", name: "Park Pitch" }, geometry: { type: "Polygon", coordinates: [[[1, 1], [3, 1], [3, 2], [1, 2], [1, 1]]] } }),
  line({ type: "Feature", id: "n2", properties: { leisure: "sports_centre", sport: "soccer", name: "Dome" }, geometry: { type: "Point", coordinates: [8, 8] } }),
  line({ type: "Feature", id: "n3", properties: { leisure: "pitch", sport: "soccer", name: "In The Hole" }, geometry: { type: "Point", coordinates: [5, 5] } }),
  line({ type: "Feature", id: "n4", properties: { leisure: "pitch", sport: "soccer", name: "Outside" }, geometry: { type: "Point", coordinates: [20, 5] } }),
  line({ type: "Feature", id: "n5", properties: { leisure: "pitch", sport: "soccer" }, geometry: { type: "Point", coordinates: [2, 8] } }),
  line({ type: "Feature", id: "n6", properties: { leisure: "pitch", sport: "soccer;basketball", name: "Mixed" }, geometry: { type: "Point", coordinates: [2, 8] } }),
  line({ type: "Feature", id: "w7", properties: { building: "yes", sport: "soccer", name: "Soccer Hall" }, geometry: { type: "LineString", coordinates: [[7, 1], [9, 3]] } }),
  "",
].join("\n");

describe("osm extract", () => {
  test("predicate mirrors the Overpass query", () => {
    expect(matchesSoccerQuery("way", { leisure: "pitch", sport: "soccer", name: "A" })).toBe(true);
    expect(matchesSoccerQuery("node", { leisure: "sports_centre", sport: "soccer", name: "A" })).toBe(true);
    expect(matchesSoccerQuery("way", { building: "yes", sport: "soccer", name: "A" })).toBe(true);
    expect(matchesSoccerQuery("node", { building: "yes", sport: "soccer", name: "A" })).toBe(false);
    expect(matchesSoccerQuery("way", { leisure: "pitch", sport: "soccer" })).toBe(false);
    expect(matchesSoccerQuery("way", { leisure: "pitch", sport: "soccer;basketball", name: "A" })).toBe(false);
  });

  test("decodes osmium area ids back to the way or relation", () => {
    expect(decodeId("a2")).toEqual({ kind: "w", id: 1 });
    expect(decodeId("a85")).toEqual({ kind: "r", id: 42 });
    expect(decodeId("w7")).toEqual({ kind: "w", id: 7 });
    expect(decodeId("n3")).toEqual({ kind: "n", id: 3 });
    expect(decodeId("x1")).toBeNull();
  });

  test("point in polygon treats holes as outside", () => {
    expect(pointInPolygons(1, 1, [square])).toBe(true);
    expect(pointInPolygons(5, 5, [square])).toBe(false);
    expect(pointInPolygons(11, 5, [square])).toBe(false);
  });

  test("parses geojsonseq and cuts one city by its boundary", () => {
    const extract = parseExtract(seq);
    expect(extract.boundaries.has(42)).toBe(true);
    const inCity = elementsInCity(extract, "Testville", 42);
    expect(inCity.map((e) => `${e.type}/${e.id}`).sort()).toEqual(["node/2", "way/1", "way/7"]);
    const pitch = inCity.find((e) => e.id === 1)!;
    expect(pitch.center).toEqual({ lat: 1.5, lon: 2 });
  });

  test("a missing boundary fails the city instead of returning nothing", () => {
    expect(() => elementsInCity(parseExtract(seq), "Nowhere", 99)).toThrow(/no boundary relation 99/);
  });
});
