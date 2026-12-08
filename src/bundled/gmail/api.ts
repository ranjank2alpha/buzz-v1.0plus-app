import { invoke } from "@tauri-apps/api/core";

/** Native commands in src-tauri/src/k2_gmail.rs. */
export type EmailAttachment = Readonly<{
  messageId: string;
  attachmentId: string;
  name: string;
  mime: string;
  size: number;
}>;
export type EmailSummary = Readonly<{
  id: string;
  threadId: string;
  from: string;
  subject: string;
  dateMs: number;
  snippet: string;
  attachments: readonly EmailAttachment[];
}>;
export type SearchPage = Readonly<{
  emails: readonly EmailSummary[];
  nextPageToken?: string | null;
}>;
export type EmailDetail = EmailSummary &
  Readonly<{
    to: string;
    cc: string;
    replyTo: string;
    messageId: string;
    references: string;
    text?: string | null;
    html?: string | null;
    me: string;
  }>;
export type BuzzFile = Readonly<{ source: string; name: string; mime: string }>;
export type SendRequest = Readonly<{
  to: string;
  cc: string;
  subject: string;
  text: string;
  replyTo?: string;
  buzzFiles: readonly BuzzFile[];
  gmailFiles: readonly Readonly<{
    messageId: string;
    attachmentId: string;
    name: string;
    mime: string;
  }>[];
}>;

export const gmail = {
  search: (query: string, pageToken?: string | null) =>
    invoke<SearchPage>("gmail_search", { query, pageToken: pageToken ?? null }),
  message: (id: string) => invoke<EmailDetail>("gmail_message", { id }),
  /** One attachment as a File, ready for the draft or an upload. */
  async attachment(attachment: EmailAttachment): Promise<File> {
    const bytes = await invoke<ArrayBuffer>("gmail_attachment", {
      messageId: attachment.messageId,
      attachmentId: attachment.attachmentId,
    });
    return new File([bytes], attachment.name, {
      type: attachment.mime || "application/octet-stream",
    });
  },
  /** Null when the person pressed Cancel in the native confirmation. */
  send: (request: SendRequest) =>
    invoke<{ id: string; threadId?: string | null } | null>("gmail_send", {
      request,
    }),
};

export const sizeLabel = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
