import type { Album, AlbumOrder } from "./navidrome.ts";

/** Without a year an album goes to the end, whichever way round. Also used by the pages. */
export function sortAlbums(albums: Album[], order: AlbumOrder): Album[] {
  const title = (a: Album, b: Album) => a.title.localeCompare(b.title, "de", { numeric: true });
  if (order === "added") return albums;
  return [...albums].sort(order === "title" ? title : (a, b) => Number(!a.year) - Number(!b.year) || (order === "newest" ? b.year - a.year : a.year - b.year) || title(a, b));
}
