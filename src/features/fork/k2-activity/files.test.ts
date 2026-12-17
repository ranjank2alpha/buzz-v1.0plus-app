import { describe, expect, it } from "vitest";
import type { RelayEvent } from "../../relay/events";
import { supersedesTag } from "../file-versions/supersedes";
import { fileType, filterFiles, typeLabel, windowFiles } from "./files";

const origin = "https://relay.test";
const alice = "a".repeat(64);
const bob = "b".repeat(64);
let next = 1;
const id = () => (next++).toString(16).padStart(64, "0");

function upload(
  channelId: string,
  at: number,
  name: string,
  mime: string,
  { author = alice, replaces }: { author?: string; replaces?: RelayEvent } = {},
): RelayEvent {
  const hash = id();
  const url = `${origin}/media/${hash}.bin`;
  return {
    id: id(),
    pubkey: author,
    created_at: at,
    kind: 9,
    content: `[${name}](<${url}>)`,
    tags: [
      ["h", channelId],
      [
        "imeta",
        `url ${url}`,
        `m ${mime}`,
        "size 2048",
        `x ${hash}`,
        `filename ${name}`,
      ],
      ...(replaces ? [supersedesTag({ messageId: replaces.id }, url)] : []),
    ],
    sig: "",
  } as RelayEvent;
}

const link = (channelId: string, at: number, url: string): RelayEvent =>
  ({
    id: id(),
    pubkey: bob,
    created_at: at,
    kind: 9,
    content: `See ${url}`,
    tags: [["h", channelId]],
    sig: "",
  }) as RelayEvent;

const map = (events: RelayEvent[]) =>
  new Map(events.map((event) => [event.id, event]));

describe("All files", () => {
  it("lists every channel's files and links in the window, newest first", () => {
    const report = upload("a", 1100, "report.pdf", "application/pdf");
    const photo = upload("b", 1300, "photo.png", "image/png", { author: bob });
    const drive = link(
      "a",
      1200,
      "https://drive.google.com/file/d/1AbC_d/view",
    );
    const old = upload("a", 500, "old.pdf", "application/pdf");
    const rows = windowFiles(
      map([report, photo, drive, old]),
      new Set(["a", "b"]),
      1000,
      {},
    );
    expect(rows.map((row) => row.chain.latest.messageId)).toEqual([
      photo.id,
      drive.id,
      report.id,
    ]);
    expect(rows.map((row) => typeLabel(row.chain.latest))).toEqual([
      "Image",
      "Google Drive",
      "PDF",
    ]);
    expect(rows.map((row) => fileType(row.chain.latest))).toEqual([
      "images",
      "links",
      "documents",
    ]);
  });

  it("shows the newest version per row, and marks an earlier one outside the window", () => {
    const v1 = upload("a", 500, "plan.pdf", "application/pdf");
    const v2 = upload("a", 1100, "plan v2.pdf", "application/pdf", {
      replaces: v1,
    });
    const v3 = upload("a", 1200, "plan v3.pdf", "application/pdf", {
      replaces: v2,
    });
    const [row] = windowFiles(map([v2, v3]), new Set(["a"]), 1000, {});
    expect(row?.chain.latest.messageId).toBe(v3.id);
    expect(row?.chain.older.map((file) => file.messageId)).toEqual([v2.id]);
    expect(row?.olderOutside).toBe(true);
    const [whole] = windowFiles(map([v1, v2, v3]), new Set(["a"]), 0, {});
    expect(whole?.olderOutside).toBe(false);
  });

  it("filters by name, type, conversation and person", () => {
    const report = upload("a", 1100, "Q3 report.pdf", "application/pdf");
    const photo = upload("b", 1300, "photo.png", "image/png", { author: bob });
    const rows = windowFiles(map([report, photo]), new Set(["a", "b"]), 0, {});
    const names = (filters: Parameters<typeof filterFiles>[1]) =>
      filterFiles(rows, filters).map((row) => row.chain.latest.filename);
    expect(names({ query: "q3" })).toEqual(["Q3 report.pdf"]);
    expect(names({ query: "", type: "images" })).toEqual(["photo.png"]);
    expect(names({ query: "", channelId: "a" })).toEqual(["Q3 report.pdf"]);
    expect(names({ query: "", person: bob })).toEqual(["photo.png"]);
  });

  it("skips channels the viewer is not in", () => {
    const report = upload("left", 1100, "report.pdf", "application/pdf");
    expect(windowFiles(map([report]), new Set(["a"]), 0, {})).toEqual([]);
  });

  it("offers earlier versions the store holds before this page's window", () => {
    const v1 = upload("a", 500, "plan.pdf", "application/pdf");
    const v2 = upload("a", 1100, "plan v2.pdf", "application/pdf", {
      replaces: v1,
    });
    const [row] = windowFiles(map([v1, v2]), new Set(["a"]), 1000, {});
    expect(row?.chain.older).toEqual([]);
    expect(row?.olderOutside).toBe(true);
  });
});
