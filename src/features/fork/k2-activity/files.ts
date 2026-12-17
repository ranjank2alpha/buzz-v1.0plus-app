/**
 * Fork (All files, docs/designs/fork-ports-1.0.md section 10): every channel's
 * files and links in the window, one row per version chain. Each channel's
 * list is `channelFiles`, as in the channel Files panel.
 */
import type { RelayEvent } from "../../relay/events";
import {
  buildFileVersionChains,
  type FileVersionChain,
} from "../file-versions/chains.mjs";
import { channelFiles, type FoldAuthors } from "../file-versions/files";
import { isGoogleUrl } from "../file-versions/link-entries.mjs";
import { supersedesClaims } from "../file-versions/supersedes";
import type { VersionFile } from "../file-versions/types";

export type FileType = "documents" | "images" | "videos" | "audio" | "links";
export const FILE_TYPES: readonly Readonly<{ id: FileType; label: string }>[] =
  [
    { id: "documents", label: "Documents" },
    { id: "images", label: "Images" },
    { id: "videos", label: "Videos" },
    { id: "audio", label: "Audio" },
    { id: "links", label: "Links" },
  ];

export type FileRow = Readonly<{
  channelId: string;
  chain: FileVersionChain;
  /** An earlier version is named but not in the window. */
  olderOutside: boolean;
}>;

export const fileType = (file: VersionFile): FileType => {
  if (file.kind === "link") return "links";
  const mime = file.mime ?? "";
  if (mime.startsWith("image/")) return "images";
  if (mime.startsWith("video/")) return "videos";
  if (mime.startsWith("audio/")) return "audio";
  return "documents";
};

/** What the row calls the file's type. */
export function typeLabel(file: VersionFile) {
  if (file.kind === "link")
    return isGoogleUrl(file.url) ? "Google Drive" : "Link";
  const [kind, subtype] = (file.mime ?? "").split("/");
  if (subtype === "pdf") return "PDF";
  if (kind === "image") return "Image";
  if (kind === "video") return "Video";
  if (kind === "audio") return "Audio";
  const extension = /\.([A-Za-z0-9]{1,8})$/.exec(file.filename ?? "")?.[1];
  return extension ? extension.toUpperCase() : "File";
}

const channelOf = (event: RelayEvent) => {
  const tags = event.tags.filter(([name]) => name === "h");
  return tags.length === 1 ? tags[0]?.[1] : undefined;
};

/** Every channel's version chains in the window, newest first. */
export function windowFiles(
  events: ReadonlyMap<string, RelayEvent>,
  channelIds: ReadonlySet<string>,
  since: number,
  authors: FoldAuthors,
): FileRow[] {
  const byChannel = new Map<string, RelayEvent[]>();
  for (const event of events.values()) {
    const channel = channelOf(event);
    if (!channel || !channelIds.has(channel)) continue;
    const list = byChannel.get(channel) ?? [];
    list.push(event);
    byChannel.set(channel, list);
  }
  const rows: FileRow[] = [];
  for (const [channelId, list] of byChannel) {
    const files = channelFiles(channelId, list, authors).filter(
      (file) => file.uploadedAt >= since,
    );
    const tags = new Map(list.map((event) => [event.id, event.tags]));
    /** The file names an earlier version of itself: its own claim, or, for
     * a message's first file, a claim that names no file. */
    const claimed = (file: VersionFile) =>
      supersedesClaims(tags.get(file.messageId) ?? []).some(
        (claim) =>
          claim.newUrl === file.url ||
          (!claim.newUrl && file.eventId === file.messageId),
      );
    for (const chain of buildFileVersionChains(files)) {
      const oldest = chain.older.at(-1) ?? chain.latest;
      rows.push({
        channelId,
        chain,
        // An earlier version exists that this window does not show.
        olderOutside: !!oldest.supersedes || claimed(oldest),
      });
    }
  }
  return rows.sort(
    (a, b) =>
      b.chain.latest.uploadedAt - a.chain.latest.uploadedAt ||
      a.chain.latest.eventId.localeCompare(b.chain.latest.eventId),
  );
}

export type FileFilters = Readonly<{
  query: string;
  type?: FileType | undefined;
  channelId?: string | undefined;
  person?: string | undefined;
}>;

export function filterFiles(rows: readonly FileRow[], filters: FileFilters) {
  const query = filters.query.trim().toLocaleLowerCase();
  return rows.filter(({ channelId, chain }) => {
    const file = chain.latest;
    if (filters.type && fileType(file) !== filters.type) return false;
    if (filters.channelId && channelId !== filters.channelId) return false;
    if (filters.person && file.uploadedBy !== filters.person) return false;
    if (!query) return true;
    return [file, ...chain.older].some((version) =>
      (version.filename ?? version.url ?? "")
        .toLocaleLowerCase()
        .includes(query),
    );
  });
}
