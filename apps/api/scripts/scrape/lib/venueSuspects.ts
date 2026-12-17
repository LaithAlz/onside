/**
 * Telling a place you can play at from one you cannot (issue #569).
 *
 * The Google net pulls in stores, rentals, offices and other-sport venues
 * that carry soccer words ("Soccer World", "Canada Soccer Fan Hub Stay",
 * "Toronto Futbol Athletic Advancement, Unit 301"). Name rules in
 * refineClassifier.ts catch some; these signals catch what names cannot:
 *
 *   - nonVenueByTypes: Google's own place types, used at scrape time only
 *     (Google content is never stored, docs/scraping.md 4.4).
 *   - isParkedPage: the venue's website is a parked or for-sale domain, so
 *     the business is gone.
 *   - isOfficeAddress: a suite or upper-floor address is an office or a
 *     shop, rarely a field. A review signal, not proof.
 *
 * Pure functions; the callers are sources/googlePlaces.ts and
 * scripts/prodCheck.ts.
 */

/** Google place types that mean "not a place to play". */
export const NON_VENUE_TYPES: ReadonlySet<string> = new Set([
  // Shops
  "store",
  "sporting_goods_store",
  "clothing_store",
  "shoe_store",
  "department_store",
  "shopping_mall",
  "discount_store",
  "warehouse_store",
  // Rentals and hotels
  "lodging",
  "hotel",
  "motel",
  "hostel",
  "inn",
  "bed_and_breakfast",
  "extended_stay_hotel",
  "private_guest_room",
  "resort_hotel",
  "cottage",
  "apartment_building",
  "apartment_complex",
  "real_estate_agency",
]);

/** Google place types of a real sports facility. A place carrying one of
 *  these is kept even if it is also a store (a dome with a pro shop). */
export const FACILITY_TYPES: ReadonlySet<string> = new Set([
  "sports_complex",
  "sports_activity_location",
  "athletic_field",
  "stadium",
  "arena",
  "sports_club",
  "gym",
  "fitness_center",
]);

/** The first non-venue type when a place has one and no facility type,
 *  else null. */
export function nonVenueByTypes(types: readonly string[] | undefined): string | null {
  if (!types || types.length === 0) return null;
  if (types.some((t) => FACILITY_TYPES.has(t))) return null;
  return types.find((t) => NON_VENUE_TYPES.has(t)) ?? null;
}

const PARKED_SERVICE =
  /\b(sedoparking\.com|parkingcrew\.net|bodis\.com|hugedomains\.com|afternic\.com|dan\.com|saw\.com|undeveloped\.com)\b/i;
const FOR_SALE_DOMAIN =
  /\b(buy|purchase|acquire) this domain\b|\bthis domain (name )?(is|may be) for sale\b|\bdomain (name )?(is )?for sale\b|\bfor sale\b[\s\S]{0,400}\bdomain name\b|\bdomain name\b[\s\S]{0,400}\bfor sale\b|\bthis domain is parked\b/i;

/** True when a fetched homepage is a parked or for-sale domain page. */
export function isParkedPage(html: string): boolean {
  const head = html.slice(0, 200_000);
  return PARKED_SERVICE.test(head) || FOR_SALE_DOMAIN.test(head);
}

/** True for a suite, upper-floor, or three-digit unit address
 *  ("Unit 301", "Ste 905", "Suite 200", "3rd Floor"). A ground-floor
 *  "Unit 3" in a plaza can be a real indoor facility, so it is not flagged. */
export function isOfficeAddress(address: string | null | undefined): boolean {
  if (!address) return false;
  return (
    /\b(suite|ste)\.?\s*#?\s*\d+/i.test(address) ||
    /\bunit\s*#?\s*\d{3,}\b/i.test(address) ||
    /\b\d+(st|nd|rd|th)\s+floor\b|\bfloor\s+\d+\b/i.test(address)
  );
}
