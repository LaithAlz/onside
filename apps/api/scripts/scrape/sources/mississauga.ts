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

/** Soccer rows of CITY_POI. Verified 2026-12-09: these TYPEDESCs are the
 *  whole soccer set (11v11, 9v9, 7v7, 5v5, Lit, multipurpose, boxed). */
export const MISSISSAUGA_WHERE =
  "TYPEDESC LIKE 'Soccer%' OR TYPEDESC = 'Boxed Soccer'";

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
function mapSize(typedesc: string | null | undefined): FieldSize {
  const t = (typedesc ?? "").toLowerCase();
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
      return status === "OPEN" || status === "RCNF" || !status;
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
        surface: "grass", // muni outdoor default; can refine when source carries surface
        size: mapSize(p.TYPEDESC),
        pricePerHour: null,
        bookingUrl: null,
      };
      venue.fields.push(field);
    }
    return [...byVenue.values()];
  },
};
