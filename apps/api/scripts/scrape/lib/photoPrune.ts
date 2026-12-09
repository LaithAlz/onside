/**
 * Stored venue photos are short-lived googleusercontent URIs. Once one expires
 * it returns 403, and clients show a "Photo unavailable" box (app) or a broken
 * image (site) instead of the satellite hero they show for photo-less venues.
 * These helpers decide which stored photos to keep.
 */

/** Statuses that mean the photo is gone for good. Anything else (timeouts,
 * 5xx, 429) might be transient, so the photo is kept. */
export function isGonePhotoStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 404 || status === 410;
}

/** Drop gone photos, keeping each surviving photo's attribution aligned. */
export function keepLivePhotos(
  photos: string[],
  attributions: string[],
  statuses: number[]
): { photos: string[]; attributions: string[] } {
  const kept = { photos: [] as string[], attributions: [] as string[] };
  photos.forEach((p, i) => {
    if (isGonePhotoStatus(statuses[i] ?? 0)) return;
    kept.photos.push(p);
    kept.attributions.push(attributions[i] ?? "Photo via Google");
  });
  return kept;
}
