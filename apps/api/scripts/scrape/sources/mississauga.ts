/**
 * Mississauga city-owned soccer fields, from the city's public "City
 * Landmarks" ArcGIS layer (CITY_POI, owned by the MississaugaData account).
 * Public, no auth, ToS-safe: it is the layer behind the city's open data.
 *
 * Until 2026-12 this read the hub download `city-soccer-fields-1.geojson`.
 * Its backing `City_Soccer_Fields` layer went token-only and the download
 * started returning HTTP 500 (#557). CITY_POI carries the same fields (236
 * rows vs 237) with the same PARENTID park ids, so venue external_ids are
 * unchanged. Field ids moved from the old layer's OBJECTID to GISKEY;
 * scripts/scrape/remapMississaugaFields.ts rewrote the stored ids once.
 *
 * Each feature is one *field*; we group by PARENTID (the park) so the
 * fields in one park collapse into one venue with N children.
 */

import type { ScrapeAdapter, ScrapedField, ScrapedVenue } from "../types.js";
import type { FieldSize } from "../fieldEnums.js";
import { fetchGeoJsonFeatures } from "../lib/arcgis.js";

/** Soccer rows of CITY_POI. Verified 2026-12-09: the `Soccer%` TYPEDESCs
 *  are the named soccer set (11v11, 9v9, 7v7, 5v5, Lit, multipurpose,
 *  boxed). The city's lit artificial turf fields carry no sport in their
 *  type, so they are fetched too and filtered by isSoccerField (#563). */
export const MISSISSAUGA_WHERE =
  "TYPEDESC LIKE 'Soccer%' OR TYPEDESC = 'Boxed Soccer'" +
  " OR TYPEDESC IN ('Sports Field Artificial Lit', 'Major Artificial Lit')";

/** An artificial turf field the city labels for another sport. */
const OTHER_SPORT = /\b(football|hockey|lacrosse|rugby|cricket|baseball)\b/i;

const isArtificial = (p: ArcGISProps): boolean =>
  /artificial/i.test(p.TYPEDESC ?? "");

/**
 * Parks whose turf fields other sources already list, measured 2026-12-09.
 * A city row here would be a second pin on the same pitch that dedupe
 * cannot pair (the names share nothing):
 *   P-360 Mississauga Sports and Entertainment Centre: osm "Hershey 1", 5 m
 *   P-357 Iceland Arena & Sports Park: osm "Field 1", 11 m
 *   P-459 Mattamy Sports Park: google "Churchill Meadows Soccer Field", 17 m
 */
const TURF_ALREADY_MAPPED = new Set(["P-360", "P-357", "P-459"]);

/** Keep every `Soccer%` row. Keep an artificial turf field unless its
 *  LANDMARKNAME names another sport ("Football Major Artificial Lit",
 *  "Major Artificial Lit - Field Hockey - Lacrosse") or its park is in
 *  TURF_ALREADY_MAPPED. */
export function isSoccerField(p: ArcGISProps): boolean {
  if (!isArtificial(p)) return true;
  if (TURF_ALREADY_MAPPED.has(String(p.PARENTID ?? ""))) return false;
  return !OTHER_SPORT.test(p.LANDMARKNAME ?? "");
}

const QUERY_URL =
  "https://services6.arcgis.com/hM5ymMLbxIyWTjn2/arcgis/rest/services/CITY_POI/FeatureServer/0/query?" +
  new URLSearchParams({
    where: MISSISSAUGA_WHERE,
    outFields:
      "OBJECTID,GISKEY,TYPEDESC,LANDMARKNAME,SERVSTAT,STNO,STNAME,SUFFIX,PARENTDESC,PARENTID",
    outSR: "4326",
    f: "geojson",
  }).toString();

export type ArcGISProps = {
  OBJECTID: number;
  GISKEY?: number | string | null;
  LANDMARKNAME?: string | null;
  TYPEDESC?: string | null;
  SERVSTAT?: string | null;
  STNO?: string | null;
  STNAME?: string | null;
  SUFFIX?: string | null;
  PARENTDESC?: string | null;
  PARENTID?: string | number | null;
};

type ArcGISFeature = {
  type: "Feature";
  properties: ArcGISProps;
  geometry: { type: "Point"; coordinates: [number, number] } | null;
};

/** Map Mississauga's TYPEDESC to our field_size enum. */
export function mapSize(typedesc: string | null | undefined): FieldSize {
  const t = (typedesc ?? "").toLowerCase();
  if (t.includes("artificial")) return "11v11"; // the city's major (full-size) turf fields
  if (t.includes("11")) return "11v11";
  if (t.includes("7")) return "7v7";
  if (t.includes("5")) return "5v5";
  if (t.includes("box")) return "3v3"; // boxed soccer = small-sided pad
  if (t.includes("futsal")) return "futsal";
  return "7v7"; // sensible default for muni outdoor pitches
}

export function deriveAddress(p: ArcGISProps): string {
  const street = [p.STNO, p.STNAME, p.SUFFIX]
    .map((v) => (v ?? "").toString().trim())
    .filter((v) => v.length > 0)
    .join(" ");
  // A street number alone ("3119") is not an address.
  if (street.length > 0 && /[a-z]/i.test(street)) return `${street}, Mississauga`;
  // Fall back to the park name: better than empty string for trust.
  return p.PARENTDESC ?? "Mississauga (address unavailable)";
}

export function venueKey(p: ArcGISProps): string {
  // PARENTID groups fields in the same park. When missing, fall back to
  // PARENTDESC slug — both bind multiple TYPEDESCs at the same site to
  // one venue.
  if (p.PARENTID !== undefined && p.PARENTID !== null) {
    return `mississauga:parent-${p.PARENTID}`;
  }
  const slug = (p.PARENTDESC ?? "unknown")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return `mississauga:park-${slug}`;
}

export function fieldKey(p: ArcGISProps): string {
  const gis = p.GISKEY === null || p.GISKEY === undefined ? "" : String(p.GISKEY).trim();
  if (gis.length > 0) return `mississauga:field-${gis}`;
  return `mississauga:field-oid-${p.OBJECTID}`;
}

async function fetchFeatures(): Promise<ArcGISFeature[]> {
  return (await fetchGeoJsonFeatures(QUERY_URL, "mississauga")) as unknown as ArcGISFeature[];
}

export const mississaugaAdapter: ScrapeAdapter = {
  source: "mississauga",
  label: "City of Mississauga (Open Data)",
  async run() {
    const features = await fetchFeatures();
    // Filter to active fields only — Mississauga marks closed/retired as
    // anything other than "OPEN" or "RCNF" (recently constructed).
    const active = features.filter((f) => {
      const status = f.properties.SERVSTAT?.toUpperCase();
      return (status === "OPEN" || status === "RCNF" || !status) && isSoccerField(f.properties);
    });

    // Group fields by parent park → one venue per park.
    const byVenue = new Map<string, ScrapedVenue>();
    for (const f of active) {
      const p = f.properties;
      const vKey = venueKey(p);
      let venue = byVenue.get(vKey);
      if (!venue) {
        const coord = f.geometry?.coordinates ?? null;
        venue = {
          externalId: vKey,
          name: p.PARENTDESC ?? p.LANDMARKNAME ?? "Mississauga venue",
          address: deriveAddress(p),
          lat: coord ? coord[1] : null,
          lng: coord ? coord[0] : null,
          photos: [],
          amenities: [],
          venueType: "public_park",
          fields: [],
        };
        byVenue.set(vKey, venue);
      }
      const field: ScrapedField = {
        externalId: fieldKey(p),
        name: p.LANDMARKNAME ?? `Field ${p.OBJECTID}`,
        surface: isArtificial(p) ? "turf" : "grass", // the type names turf; else muni outdoor default
        size: mapSize(p.TYPEDESC),
        pricePerHour: null,
        bookingUrl: null,
      };
      venue.fields.push(field);
    }
    return [...byVenue.values()];
  },
};
