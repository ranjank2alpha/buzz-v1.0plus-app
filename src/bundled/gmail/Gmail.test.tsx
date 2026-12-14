// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComposerToolProps } from "../../features/conversation/contracts";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
  isTauri: () => true,
}));
vi.mock("../../features/messages/prepare-attachment", () => ({
  prepareAttachment: async (file: File) => file,
}));
const { AttachFromGmail } = await import("./AttachFromGmail");
const { PostEmailPanel } = await import("./PostEmailPanel");
const { EmailMessage, startDraft } = await import("./EmailMessage");
const { GoogleAccountSettings } = await import(
  "../../features/fork/google-account/GoogleAccountSettings"
);

afterEach(() => {
  cleanup();
  invoke.mockReset();
});

const attachment = {
  messageId: "m1",
  attachmentId: "a1",
  name: "bill.pdf",
  mime: "application/pdf",
  size: 2048,
};
const summary = {
  id: "m1",
  threadId: "t1",
  from: "Aonami <bills@aonami.in>",
  subject: "December bill",
  dateMs: Date.UTC(2026, 11, 8),
  snippet: "Please find attached",
  attachments: [attachment],
};
const detail = {
  ...summary,
  to: "ranjan@k2alpha.ai, ashish@k2alpha.ai",
  cc: "",
  replyTo: "",
  messageId: "<bill-1@aonami.in>",
  references: "",
  text: "Please find attached.\n@here thanks",
  html: null,
  me: "ranjan@k2alpha.ai",
};

function gmailCommands(extra: Record<string, (args: never) => unknown> = {}) {
  invoke.mockImplementation(async (command: string, args: never) => {
    if (extra[command]) return extra[command](args);
    if (command === "gmail_search")
      return { emails: [summary], nextPageToken: null };
    if (command === "gmail_message") return detail;
    if (command === "gmail_attachment") return new Uint8Array([1, 2, 3]).buffer;
    if (command === "google_status")
      return { connected: true, gmail: true, drive: true };
    throw new Error(`unexpected ${command}`);
  });
}

const toolProps = (
  attachFiles: (files: readonly File[]) => boolean,
): ComposerToolProps =>
  ({
    session: {} as never,
    scope: "s",
    channelId: "chan-1",
    disabled: false,
    recipients: [],
    insertText: () => true,
    insertMention: () => true,
    insertMentions: () => true,
    replaceRecipients: () => true,
    insertResource: () => true as const,
    focus: () => {},
    attachFiles,
  }) as unknown as ComposerToolProps;

describe("attach from Gmail", () => {
  it("adds the ticked files to the draft", async () => {
    gmailCommands();
    const attachFiles = vi.fn(() => true);
    const view = render(<AttachFromGmail {...toolProps(attachFiles)} />);
    fireEvent.click(view.getByLabelText("Attach from Gmail"));
    await waitFor(() => view.getByText("December bill"));
    expect(invoke).toHaveBeenCalledWith("gmail_search", {
      query: "has:attachment",
      pageToken: null,
    });
    fireEvent.click(view.getByText(/bill\.pdf/));
    fireEvent.click(view.getByText("Attach 1"));
    await waitFor(() => expect(attachFiles).toHaveBeenCalled());
    const [files] = attachFiles.mock.calls[0] as unknown as [File[]];
    expect(files[0]?.name).toBe("bill.pdf");
    expect(files[0]?.type).toBe("application/pdf");
    expect(invoke).toHaveBeenCalledWith("gmail_attachment", {
      messageId: "m1",
      attachmentId: "a1",
    });
  });

  it("adds nothing after a move to another conversation", async () => {
    gmailCommands();
    const attachFiles = vi.fn(() => true);
    const view = render(<AttachFromGmail {...toolProps(attachFiles)} />);
    fireEvent.click(view.getByLabelText("Attach from Gmail"));
    await waitFor(() => view.getByText("December bill"));
    fireEvent.click(view.getByText(/bill\.pdf/));
    view.rerender(
      <AttachFromGmail
        {...{ ...toolProps(attachFiles), channelId: "chan-2" }}
      />,
    );
    fireEvent.click(view.getByText("Attach 1"));
    await waitFor(() => view.getByText(/moved to another conversation/));
    expect(attachFiles).not.toHaveBeenCalled();
  });

  it("names a file that failed and attaches the rest", async () => {
    const second = { ...attachment, attachmentId: "a2", name: "notes.txt" };
    gmailCommands({
      gmail_search: () => ({
        emails: [{ ...summary, attachments: [attachment, second] }],
      }),
      gmail_attachment: (args: { attachmentId: string }) => {
        if (args.attachmentId === "a2")
          throw { code: "error", message: "Gone" };
        return new Uint8Array([1]).buffer;
      },
    });
    const attachFiles = vi.fn(() => true);
    const view = render(<AttachFromGmail {...toolProps(attachFiles)} />);
    fireEvent.click(view.getByLabelText("Attach from Gmail"));
    await waitFor(() => view.getByText("December bill"));
    fireEvent.click(view.getByText(/bill\.pdf/));
    fireEvent.click(view.getByText(/notes\.txt/));
    fireEvent.click(view.getByText("Attach 2"));
    await waitFor(() => view.getByText(/Could not fetch notes\.txt \(Gone\)/));
    expect(attachFiles).toHaveBeenCalledTimes(1);
  });

  it("is hidden where the draft can't take files", () => {
    const { attachFiles: _, ...props } = toolProps(() => true);
    const view = render(<AttachFromGmail {...props} />);
    expect(view.queryByLabelText("Attach from Gmail")).toBeNull();
  });

  it("offers to reconnect when Gmail is not allowed", async () => {
    gmailCommands({
      gmail_search: () => {
        throw { code: "scope", message: "Gmail is not allowed." };
      },
      google_meet_connect: () => undefined,
    });
    const view = render(<AttachFromGmail {...toolProps(() => true)} />);
    fireEvent.click(view.getByLabelText("Attach from Gmail"));
    await waitFor(() => view.getByText("Gmail is not allowed."));
    fireEvent.click(view.getByText("Reconnect Google"));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("google_meet_connect"),
    );
  });
});

describe("post an email here", () => {
  function session(sendOk = true) {
    const upload = vi.fn(async (file: File) => ({
      url: `https://relay.test/media/${file.name}`,
      name: file.name,
    }));
    const send = vi.fn(async () => {
      if (!sendOk) throw new Error("refused");
      return "id";
    });
    return {
      session: { attachments: { upload }, messages: { send } } as never,
      upload,
      send,
    };
  }

  it("posts the email quoted, with its files and the Gmail link", async () => {
    gmailCommands();
    const { session: s, upload, send } = session();
    const view = render(<PostEmailPanel session={s} channelId="chan-1" />);
    await waitFor(() => view.getByText("December bill"));
    expect(invoke).toHaveBeenCalledWith("gmail_search", {
      query: "in:inbox",
      pageToken: null,
    });
    fireEvent.click(view.getByText("Choose"));
    await waitFor(() => view.getByText("Post"));
    fireEvent.click(view.getByText("Post"));
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(upload).toHaveBeenCalledTimes(1);
    const [channel, content, mentions, files] = send.mock
      .calls[0] as unknown as [string, string, string[], unknown[]];
    expect(channel).toBe("chan-1");
    expect(content).toMatch(
      /^\*\*December bill\*\*\nFrom Aonami \\<bills@aonami\\.in\\> · /,
    );
    expect(content).toContain("> @here thanks");
    expect(content).toContain("rfc822msgid%3Abill-1%40aonami.in");
    expect(mentions).toEqual([]);
    expect(files).toHaveLength(1);
    await waitFor(() => view.getByText(/Posted\./));
  });

  it("sends nothing when a file fails, and can post without it", async () => {
    gmailCommands({
      gmail_attachment: () => {
        throw {
          code: "offline",
          message: "Could not reach Google. Try again.",
        };
      },
    });
    const { session: s, send } = session();
    const view = render(<PostEmailPanel session={s} channelId="chan-1" />);
    await waitFor(() => view.getByText("Choose"));
    fireEvent.click(view.getByText("Choose"));
    await waitFor(() => view.getByText("Post"));
    fireEvent.click(view.getByText("Post"));
    await waitFor(() => view.getByText(/bill\.pdf: Could not reach Google/));
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(view.getByText("Post without it"));
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect((send.mock.calls[0] as unknown as unknown[])[3]).toEqual([]);
  });
});

describe("send by email", () => {
  const root = `**December bill**\nFrom Aonami \\<bills@aonami\\.in\\> · 2026-12-08 05:30 +05:30\n\n> text\n\n[Open in Gmail](https://mail.google.com/mail/#search/rfc822msgid%3Abill-1%40aonami.in)`;
  const reply = {
    id: "r1",
    channelId: "chan-1",
    authorId: "a",
    createdAt: 1,
    content: "Paid today. [@Ashish](nostr:npub1x)",
    mentions: [],
    attachments: [
      {
        url: "https://relay.test/media/receipt.pdf",
        kind: "file",
        name: "receipt.pdf",
        mime: "application/pdf",
        size: 10,
      },
    ],
    reactions: [],
    replyCount: 0,
    participants: [],
    threadRootId: "f".repeat(64),
  } as never;
  const session = {
    read: vi.fn(async () => [{ content: root }]),
    media: (url: string) => `buzz-media://localhost/${encodeURIComponent(url)}`,
  } as never;

  it("replies to the posted email's sender with the others in Cc", async () => {
    gmailCommands();
    const draft = await startDraft(reply, session);
    expect(invoke).toHaveBeenCalledWith("gmail_search", {
      query: "rfc822msgid:bill-1@aonami.in",
      pageToken: null,
    });
    expect(draft).toEqual({
      to: "Aonami <bills@aonami.in>",
      cc: "ashish@k2alpha.ai",
      subject: "Re: December bill",
      text: "Paid today. @Ashish",
      replyTo: "bill-1@aonami.in",
    });
  });

  it("falls back to the posted sender when the email isn't in this mailbox", async () => {
    gmailCommands({ gmail_search: () => ({ emails: [] }) });
    const draft = await startDraft(reply, session);
    expect(draft.to).toBe("Aonami <bills@aonami.in>");
    expect(draft.cc).toBe("");
    expect(draft.note).toMatch(/isn't in your Gmail/);
  });

  it("sends files by reference and stays open when the confirmation is cancelled", async () => {
    let result: unknown = null;
    gmailCommands({ gmail_send: () => result });
    const close = vi.fn();
    const view = render(
      <EmailMessage message={reply} session={session} close={close} />,
    );
    await waitFor(() => view.getByText("Reply by email"));
    fireEvent.click(view.getByText("Send"));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("gmail_send", expect.anything()),
    );
    const call = invoke.mock.calls.find(([c]) => c === "gmail_send");
    expect(call?.[1]).toEqual({
      request: {
        to: "Aonami <bills@aonami.in>",
        cc: "ashish@k2alpha.ai",
        subject: "Re: December bill",
        text: "Paid today. @Ashish",
        replyTo: "bill-1@aonami.in",
        buzzFiles: [
          {
            source:
              "buzz-media://localhost/https%3A%2F%2Frelay.test%2Fmedia%2Freceipt.pdf",
            name: "receipt.pdf",
            mime: "application/pdf",
          },
        ],
        gmailFiles: [],
      },
    });
    await waitFor(() => expect(view.getByText("Send")).toBeTruthy());
    expect(view.queryByText(/Sent\./)).toBeNull();
    result = { id: "x" };
    fireEvent.click(view.getByText("Send"));
    await waitFor(() => view.getByText(/Sent\./));
  });
});

describe("Google account settings", () => {
  it("says what needs a reconnect, and says plugins can read mail", async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === "google_status")
        return { connected: true, gmail: true, drive: false };
      return undefined;
    });
    const view = render(<GoogleAccountSettings />);
    await waitFor(() => view.getByText(/Connected without Google Drive/));
    expect(
      view.getByText(/plugins installed in Buzz can read your mail/),
    ).toBeTruthy();
    fireEvent.click(view.getByText("Reconnect"));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("google_meet_connect"),
    );
  });
});
