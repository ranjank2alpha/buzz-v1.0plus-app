/** Fork (k2alpha, 1.0.19-1): team versions (docs/designs/fork-ports-1.0.md,
 * section 7). Pure parts, tested without a relay. */

export type Report = Readonly<{
  pubkey: string;
  version: string;
  platform: string;
  /** Unix seconds. */
  at: number;
}>;

/** Reports older than this are not read; their senders count as not reported. */
export const WINDOW_DAYS = 30;

/** `X.Y.Z-N` compared part by part as numbers; a missing part is 0. */
export function compareVersions(a: string, b: string) {
  const parts = (value: string) =>
    value
      .replace(/^v/, "")
      .split(/[.-]/)
      .map((part) => (/^\d+$/.test(part) ? Number(part) : Number.NaN));
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i] ?? 0;
    const y = right[i] ?? 0;
    if (Number.isNaN(x) || Number.isNaN(y)) return a.localeCompare(b);
    if (x !== y) return x - y;
  }
  return 0;
}

/** The newest report per person and computer platform. */
export function newestPerDevice(reports: readonly Report[]) {
  const newest = new Map<string, Report>();
  for (const report of reports) {
    const key = `${report.pubkey}:${report.platform}`;
    const seen = newest.get(key);
    if (!seen || report.at > seen.at) newest.set(key, report);
  }
  return [...newest.values()];
}

export function platformLabel(platform: string) {
  if (platform.startsWith("windows")) return "Windows";
  if (platform === "macos-aarch64") return "Mac";
  if (platform.startsWith("macos")) return "Mac (Intel)";
  if (platform.startsWith("linux")) return "Linux";
  return platform;
}

/** What this device last sent, per community and viewer. */
export type Sent = Readonly<{ version: string; day: string }>;

export const today = (now: Date) => now.toISOString().slice(0, 10);

/** A report is due after an update, and once a day. */
export const reportDue = (
  last: Sent | undefined,
  version: string,
  day: string,
) => !last || last.version !== version || last.day !== day;
