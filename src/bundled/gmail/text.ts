/** Pure text for the Gmail plugin: what a posted email reads as, the link
 * that names it, and a Buzz message turned into an email's text. */

const encoder = new TextEncoder();
export const byteLength = (text: string) => encoder.encode(text).length;

/** At most `max` UTF-8 bytes of `text`, never splitting a character. */
export function cutToBytes(text: string, max: number): string {
  if (byteLength(text) <= max) return text;
  let used = 0;
  let out = "";
  for (const char of text) {
    const size = byteLength(char);
    if (used + size > max) break;
    used += size;
    out += char;
  }
  return out;
}

/** Markdown-significant characters shown as themselves. */
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()<>#+\-.!|~]/g, (char) => `\\${char}`);
}

/** Every line quoted, so an `@channel` in an email alerts no one. */
export function quote(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

const LINK_PREFIX = "https://mail.google.com/mail/#search/rfc822msgid%3A";
const MESSAGE_ID = /^[\x21-\x7e]{1,250}$/;

/** The Message-ID without brackets, or undefined when it isn't a valid one. */
export function messageId(value: string): string | undefined {
  const id = value.trim().replace(/^</, "").replace(/>$/, "");
  return MESSAGE_ID.test(id) && !/[<>]/.test(id) ? id : undefined;
}

/** "Open in Gmail" for the email with this Message-ID. */
export function gmailLink(id: string): string {
  const clean = messageId(id);
  if (!clean) throw new Error("Not a Message-ID");
  return `${LINK_PREFIX}${encodeURIComponent(clean).replace(
    /[()'!*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )}`;
}

/** The Message-ID an "Open in Gmail" link in `content` names, if any. */
export function linkedMessageId(content: string): string | undefined {
  const start = content.indexOf(`(${LINK_PREFIX}`);
  if (start < 0) return undefined;
  const rest = content.slice(start + 1 + LINK_PREFIX.length);
  const end = rest.indexOf(")");
  if (end < 0) return undefined;
  try {
    return messageId(decodeURIComponent(rest.slice(0, end)));
  } catch {
    return undefined;
  }
}

/** The sender as the posted email shows it ("From <sender> · <date>"). */
export function postedSender(content: string): string | undefined {
  const line = content.split("\n").find((value) => value.startsWith("From "));
  if (!line) return undefined;
  const sender = line.slice(5).split(" · ")[0];
  return sender ? sender.replace(/\\(.)/g, "$1") : undefined;
}

/** The subject as the posted email shows it (its first, bold line). */
export function postedSubject(content: string): string | undefined {
  const first = content.split("\n")[0] ?? "";
  const match = /^\*\*(.*)\*\*$/.exec(first);
  return match?.[1] ? match[1].replace(/\\(.)/g, "$1") : undefined;
}

/** HTML mail as text: parsed, never inserted; styles and scripts dropped. */
export function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const node of doc.querySelectorAll("style, script, head")) node.remove();
  for (const node of doc.querySelectorAll("br")) node.replaceWith("\n");
  for (const node of doc.querySelectorAll("p, div, li, tr, h1, h2, h3, h4"))
    node.append("\n");
  return (doc.body?.textContent ?? "")
    .replace(/ /g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The posted email's text budget, so the message stays under the relay's
 * 32 KB event limit with its links and attachment tags. */
export const EMAIL_TEXT_MAX_BYTES = 16 * 1024;

export type PostedEmail = Readonly<{
  subject: string;
  from: string;
  dateMs: number;
  text: string;
  messageId: string;
}>;

/** "2026-12-08 14:05 +05:30" in this computer's zone. */
export function isoDate(
  ms: number,
  offsetMinutes = -new Date(ms).getTimezoneOffset(),
) {
  const local = new Date(ms + offsetMinutes * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())} ${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())} ${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** The message posted for an email. */
export function emailPost(email: PostedEmail, offsetMinutes?: number): string {
  const text = email.text.trim();
  const cut = cutToBytes(text, EMAIL_TEXT_MAX_BYTES);
  const body =
    cut.length < text.length ? `${cut}\n\n(continued in Gmail)` : cut;
  const lines = [
    `**${escapeMarkdown(email.subject.trim() || "(no subject)")}**`,
    `From ${escapeMarkdown(email.from.trim() || "unknown sender")} · ${isoDate(email.dateMs, offsetMinutes)}`,
  ];
  if (body) lines.push("", quote(body));
  const id = messageId(email.messageId);
  if (id) lines.push("", `[Open in Gmail](${gmailLink(id)})`);
  return lines.join("\n");
}

/** A Buzz message as an email's plain text: mentions by name, links with
 * their address, Buzz file links left out (the files go as attachments). */
export function plainText(content: string): string {
  return content
    .replace(/\[(@[^\]]+)\]\(nostr:[^)]+\)/g, "$1")
    .replace(/!?\[([^\]]*)\]\((https?:\/\/[^)\s]+\/media\/[^)\s]+)\)/g, "")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, url) =>
      label === url ? url : `${label} (${url})`,
    )
    .replace(/nostr:[a-z0-9]+/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The reply's subject: one `Re:`, however many the original has. */
export function replySubject(subject: string): string {
  return `Re: ${subject.trim().replace(/^(\s*re\s*:\s*)+/i, "")}`;
}

/** Splits an address list on commas and semicolons outside quotes and <>. */
export function splitAddresses(list: string): string[] {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  let angle = false;
  for (const char of list) {
    if (char === '"') quoted = !quoted;
    else if (char === "<" && !quoted) angle = true;
    else if (char === ">" && !quoted) angle = false;
    if ((char === "," || char === ";") && !quoted && !angle) {
      if (current.trim()) out.push(current.trim());
      current = "";
    } else current += char;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/** The bare address in "Name <a@b>" or "a@b", lower-cased. */
export const addressOf = (entry: string) =>
  (/<([^>]+)>\s*$/.exec(entry)?.[1] ?? entry).trim().toLowerCase();

/** Who a reply goes to: Reply-To, else From, in To; everyone else on the
 * original in Cc; never the person replying. When the original came from
 * the person, it goes to the original's To instead. */
export function replyRecipients(
  original: Readonly<{ from: string; replyTo: string; to: string; cc: string }>,
  self: readonly string[],
): { to: string[]; cc: string[] } {
  const mine = new Set(self.map((value) => value.toLowerCase()));
  const sender = splitAddresses(original.replyTo || original.from);
  const fromSelf = sender.every((entry) => mine.has(addressOf(entry)));
  const to = fromSelf ? splitAddresses(original.to) : sender;
  const seen = new Set(to.map(addressOf));
  const cc: string[] = [];
  for (const entry of [
    ...(fromSelf ? [] : splitAddresses(original.to)),
    ...splitAddresses(original.cc),
  ]) {
    const address = addressOf(entry);
    if (mine.has(address) || seen.has(address)) continue;
    seen.add(address);
    cc.push(entry);
  }
  return { to: to.filter((entry) => !mine.has(addressOf(entry))), cc };
}
