import { itemPhotoUrl } from "./item-photo";

// Where the browser loads a stored mock-up image from. Private Blob images go
// through the /api/item-photo proxy; a data: image (only stored when no Blob
// store is connected, i.e. local testing) is used as-is.
export function mockupSrc(blobUrl: string): string {
  return blobUrl.startsWith("data:image/") ? blobUrl : itemPhotoUrl(blobUrl);
}
