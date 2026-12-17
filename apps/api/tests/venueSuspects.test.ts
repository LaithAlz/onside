import { describe, expect, it } from "bun:test";

import { isOfficeAddress, isParkedPage, nonVenueByTypes } from "../scripts/scrape/lib/venueSuspects";

describe("nonVenueByTypes (issue #569)", () => {
  it("flags stores and rentals that carry no facility type", () => {
    expect(nonVenueByTypes(["sporting_goods_store", "store", "point_of_interest"])).toBe("sporting_goods_store");
    expect(nonVenueByTypes(["lodging", "point_of_interest", "establishment"])).toBe("lodging");
    expect(nonVenueByTypes(["private_guest_room"])).toBe("private_guest_room");
  });
  it("keeps a facility even when it also sells things", () => {
    expect(nonVenueByTypes(["sports_complex", "store", "establishment"])).toBeNull();
    expect(nonVenueByTypes(["stadium", "point_of_interest"])).toBeNull();
  });
  it("keeps places with no types or only generic ones", () => {
    expect(nonVenueByTypes(undefined)).toBeNull();
    expect(nonVenueByTypes([])).toBeNull();
    expect(nonVenueByTypes(["point_of_interest", "establishment"])).toBeNull();
  });
});

describe("isParkedPage", () => {
  it("catches the soccerworld.ca for-sale page and common parkers", () => {
    expect(
      isParkedPage(
        "<title>SoccerWorld.ca - For Sale</title><meta name=description content=\"Saw.com has successfully helped thousands of buyers acquire the perfect domain name.\">"
      )
    ).toBe(true);
    expect(isParkedPage("<p>This domain may be for sale!</p>")).toBe(true);
    expect(isParkedPage("<script src='https://www.sedoparking.com/x.js'></script>")).toBe(true);
    expect(isParkedPage("<a href='https://www.hugedomains.com/domain_profile.cfm'>Buy</a>")).toBe(true);
  });
  it("leaves real venue pages alone", () => {
    expect(isParkedPage("<title>Toronto Soccerplex</title><p>Book a field. Equipment for sale at the front desk.</p>")).toBe(false);
    expect(isParkedPage("<a href='https://jordan.com'>Jordan</a><a href='https://seesaw.com'>x</a>")).toBe(false);
  });
});

describe("isOfficeAddress", () => {
  it("flags suites, upper floors and three-digit units", () => {
    expect(isOfficeAddress("339 Queen St E Unit 301, Toronto, ON M5A 1S9")).toBe(true);
    expect(isOfficeAddress("1867 Yonge St Ste 905, Toronto, ON M4S 1Y5")).toBe(true);
    expect(isOfficeAddress("100 King St W, Suite 200, Toronto")).toBe(true);
    expect(isOfficeAddress("20 Bay St, 3rd Floor, Toronto")).toBe(true);
  });
  it("leaves ground-floor units and plain addresses alone", () => {
    expect(isOfficeAddress("521 North Service Rd E Unit 3, Oakville, ON L6H 1A5")).toBe(false);
    expect(isOfficeAddress("176 Cherry St, Toronto, ON M5A 3L2")).toBe(false);
    expect(isOfficeAddress("8950 McLaughlin Rd S Building D, Brampton")).toBe(false);
    expect(isOfficeAddress(null)).toBe(false);
  });
});
