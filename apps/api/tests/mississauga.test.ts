import { describe, expect, test } from "bun:test";

import { deriveAddress, fieldKey, isSoccerField, mapSize, venueKey } from "../scripts/scrape/sources/mississauga";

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

  test("artificial turf fields are kept unless labelled for another sport", () => {
    const turf = (LANDMARKNAME: string) => ({ OBJECTID: 1, TYPEDESC: "Sports Field Artificial Lit", LANDMARKNAME });
    expect(isSoccerField(turf("Major Artificial Lit"))).toBe(true);
    expect(isSoccerField(turf("Sports Field Artificial Lit"))).toBe(true);
    expect(isSoccerField({ OBJECTID: 1, TYPEDESC: "Major Artificial Lit", LANDMARKNAME: "Major Artifical Field" })).toBe(true);
    expect(isSoccerField(turf("Football Major Artificial Lit"))).toBe(false);
    expect(isSoccerField(turf("Major Artificial Lit - Field Hockey - Lacrosse"))).toBe(false);
    expect(isSoccerField({ OBJECTID: 1, TYPEDESC: "Soccer Field 7v7", LANDMARKNAME: "Football Field 2" })).toBe(true);
    expect(isSoccerField({ OBJECTID: 1, TYPEDESC: "Major Artificial Lit", LANDMARKNAME: "Major Artificial Lit", PARENTID: "P-459" })).toBe(false);
  });

  test("artificial turf maps to full size; soccer types keep their size", () => {
    expect(mapSize("Sports Field Artificial Lit")).toBe("11v11");
    expect(mapSize("Soccer Field 5v5")).toBe("5v5");
  });
});
