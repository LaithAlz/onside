import { describe, expect, test } from "bun:test";

import { deriveAddress, fieldKey, venueKey } from "../scripts/scrape/sources/mississauga";

describe("mississauga CITY_POI mapping", () => {
  test("venue key uses the park id, unchanged from the old layer", () => {
    expect(venueKey({ OBJECTID: 1, PARENTID: "P-002" })).toBe("mississauga:parent-P-002");
  });

  test("field key uses the numeric GISKEY, with an OBJECTID fallback that cannot collide with old ids", () => {
    expect(fieldKey({ OBJECTID: 1926, GISKEY: 418069 })).toBe("mississauga:field-418069");
    expect(fieldKey({ OBJECTID: 1926, GISKEY: null })).toBe("mississauga:field-oid-1926");
  });

  test("address comes from the street parts, else the park name", () => {
    expect(deriveAddress({ OBJECTID: 1, STNO: "3119", STNAME: "Constitution", SUFFIX: "Blvd", PARENTDESC: "Applewood Heights" })).toBe(
      "3119 Constitution Blvd, Mississauga"
    );
    expect(deriveAddress({ OBJECTID: 1, STNO: "12", STNAME: " ", SUFFIX: null, PARENTDESC: "Serson Park" })).toBe("Serson Park");
  });
});
