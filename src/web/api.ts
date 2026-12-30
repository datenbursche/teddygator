import type { Item, Series } from "../server/store.ts";
import type { NotifyKind } from "../server/notify.ts";
import type { Box } from "../server/teddycloud.ts";
import type { ChipKind, MappingView } from "../server/mapping.ts";

export type ShelfItem = Item & { onChip: boolean };
export interface State {
  connection: "ok" | "missing" | "unreachable"; boxes: (Box & { isNew: boolean })[]; box: string | null; items: ShelfItem[]; series: (Omit<Series, "skipped"> & { /** When a story with the latest episodes is renewed next, if there is a fixed moment. */ next: number | null })[]; mapping: MappingView | null; /** Whether endless content may go on chips. */ liveChips: boolean; version: string;
  settings: { teddycloudUrl: string; audiobookshelfUrl: string; hasAudiobookshelfToken: boolean; audiobookshelfLibraries: string[] | null; ardOn: boolean; navidromeUrl: string; navidromeUser: string; hasNavidromePassword: boolean; hasPassword: boolean; notifyKind: "" | NotifyKind; notifyUrl: string; notifyTarget: string; hasNotifyToken: boolean; theme: string; language: string; /** What "like the device" came to in the browser that was here last. */ spoken: string };
}
export interface Chip {
  ruid: string; source: string; model: string; live: boolean; exists: boolean; series: string; episode: string; picture: string; tracks: string[]; itemId: string | null; own: boolean; bought: boolean; claimed: boolean;
  mismatch: { item: string } | null; /** The last change of this chip, if it can still be taken back. */ undo?: number | null;
}
export type Placed = { ruid: null } | { ruid: string; at: number | null; kind: ChipKind; chip: Chip | null };
export class ApiError extends Error {}

export async function api<T = any>(path: string, method = "GET", body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { method, headers: method === "GET" ? {} : { "x-teddygator": "1", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new ApiError("offline"); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(data.error ?? "unknown");
  return data;
}
