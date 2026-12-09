/**
 * Read OSM soccer venues from a local extract instead of public Overpass
 * (#557). In CI, scrape.yml downloads Geofabrik's daily Ontario extract and
 * runs:
 *
 *   osmium tags-filter ontario.pbf nw/sport=soccer r/boundary=administrative -o gta.pbf
 *   osmium export gta.pbf -f geojsonseq -u type_id -o osm.geojsonseq
 *
 * The result (a few MB) holds every soccer-tagged node and way in Ontario
 * plus the admin boundaries. This module reproduces, in memory, what the
 * Overpass query in sources/osm.ts asked for: named pitches, sports centres
 * and soccer buildings whose centre lies inside the city's boundary
 * relation. Pure apart from reading the file, so the matching is tested.
 *
 * Why: in 2026-12 every public Overpass instance was at capacity or
 * erroring, and 7 of 12 cities lost every attempt. A Geofabrik download is
 * one plain HTTPS file from a CDN, refreshed daily.
 */

import { readFileSync } from "node:fs";

export type OsmTags = Record<string, string | undefined>;

/** Same shape the Overpass path produces (`out center tags`). */
export type ExtractElement = {
  type: "node" | "way";
  id: number;
  center: { lat: number; lon: number };
  tags: OsmTags;
};

type Position = [number, number];
type Geometry =
  | { type: "Point"; coordinates: Position }
  | { type: "LineString"; coordinates: Position[] }
  | { type: "Polygon"; coordinates: Position[][] }
  | { type: "MultiPolygon"; coordinates: Position[][][] };

type ExtractFeature = { id?: string; properties?: OsmTags; geometry?: Geometry | null };

export type OsmExtract = {
  elements: ExtractElement[];
  /** Boundary relation id -> polygons (each polygon: outer ring then holes). */
  boundaries: Map<number, Position[][][]>;
};

/** The Overpass query in sources/osm.ts, as a predicate. */
export function matchesSoccerQuery(type: "node" | "way", tags: OsmTags): boolean {
  if (tags["sport"] !== "soccer" || !tags["name"]) return false;
  if (tags["leisure"] === "pitch" || tags["leisure"] === "sports_centre") return true;
  return type === "way" && !!tags["building"];
}

/** Overpass `out center` for a way is the centre of its bounding box. */
function bboxCenter(points: Position[]): { lat: number; lon: number } | null {
  if (points.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { lat: (minY + maxY) / 2, lon: (minX + maxX) / 2 };
}

function allPositions(g: Geometry): Position[] {
  switch (g.type) {
    case "Point":
      return [g.coordinates];
    case "LineString":
      return g.coordinates;
    case "Polygon":
      return g.coordinates.flat();
    case "MultiPolygon":
      return g.coordinates.flat(2);
  }
}

/** Even-odd ray cast over every ring, so holes count as outside. */
export function pointInPolygons(lon: number, lat: number, polygons: Position[][][]): boolean {
  let inside = false;
  for (const polygon of polygons) {
    for (const ring of polygon) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i]!;
        const [xj, yj] = ring[j]!;
        if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
          inside = !inside;
        }
      }
    }
  }
  return inside;
}

/** Parse `osmium export -f geojsonseq` output (RS-prefixed lines allowed). */
export function parseExtract(text: string): OsmExtract {
  const elements: ExtractElement[] = [];
  const boundaries = new Map<number, Position[][][]>();
  for (const raw of text.split("\n")) {
    const line = raw.replace(/^\x1e/, "").trim();
    if (line.length === 0) continue;
    const f = JSON.parse(line) as ExtractFeature;
    const m = /^([nwr])(\d+)$/.exec(f.id ?? "");
    if (!m || !f.geometry) continue;
    const kind = m[1];
    const id = Number(m[2]);
    const tags = f.properties ?? {};
    if (kind === "r") {
      if (tags["boundary"] !== "administrative") continue;
      if (f.geometry.type === "Polygon") boundaries.set(id, [f.geometry.coordinates]);
      else if (f.geometry.type === "MultiPolygon") boundaries.set(id, f.geometry.coordinates);
      continue;
    }
    const type = kind === "n" ? "node" : "way";
    if (!matchesSoccerQuery(type, tags)) continue;
    const center = bboxCenter(allPositions(f.geometry));
    if (!center) continue;
    elements.push({ type, id, center, tags });
  }
  return { elements, boundaries };
}

export function loadExtract(path: string): OsmExtract {
  return parseExtract(readFileSync(path, "utf8"));
}

/** Elements inside one city's boundary; throws if the boundary is missing,
 *  so the city is reported as failed rather than silently empty. */
export function elementsInCity(extract: OsmExtract, cityName: string, relationId: number): ExtractElement[] {
  const polygons = extract.boundaries.get(relationId);
  if (!polygons) {
    throw new Error(`OSM extract has no boundary relation ${relationId} for ${cityName}`);
  }
  return extract.elements.filter((e) => pointInPolygons(e.center.lon, e.center.lat, polygons));
}
