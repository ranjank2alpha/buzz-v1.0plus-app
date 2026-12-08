// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { detectMentionScope } from "../../features/fork/mention-scope";
import {
  byteLength,
  cutToBytes,
  EMAIL_TEXT_MAX_BYTES,
  emailPost,
  escapeMarkdown,
  gmailLink,
  htmlToText,
  isoDate,
  linkedMessageId,
  plainText,
  postedSender,
  postedSubject,
  replyRecipients,
  replySubject,
  splitAddresses,
} from "./text";

const email = {
  subject: "Invoice *Dec* [final]",
  from: "Aonami <bills@aonami.in>",
  dateMs: Date.UTC(2026, 11, 8, 8, 35),
  text: "Hello team,\n@channel please pay.\n\nThanks",
  messageId: "<CAB(x)1@mail.gmail.com>",
};

describe("posted email", () => {
  it("quotes the text, escapes the headers and links back to Gmail", () => {
    const post = emailPost(email, 330);
    expect(post.split("\n")[0]).toBe("**Invoice \\*Dec\\* \\[final\\]**");
    expect(post.split("\n")[1]).toBe(
      "From Aonami \\<bills@aonami\\.in\\> · 2026-12-08 14:05 +05:30",
    );
    expect(post).toContain(
      "> Hello team,\n> @channel please pay.\n>\n> Thanks",
    );
    expect(post).toContain(
      "[Open in Gmail](https://mail.google.com/mail/#search/rfc822msgid%3ACAB%28x%291%40mail.gmail.com)",
    );
    expect(linkedMessageId(post)).toBe("CAB(x)1@mail.gmail.com");
    expect(postedSubject(post)).toBe("Invoice *Dec* [final]");
    expect(postedSender(post)).toBe("Aonami <bills@aonami.in>");
  });

  it("never alerts the channel for an @channel inside the email", () => {
    expect(detectMentionScope(emailPost(email))).toBeFalsy();
  });

  it("cuts long non-ASCII text by bytes and says so", () => {
    const long = "बिल ".repeat(4000);
    const post = emailPost({ ...email, text: long });
    expect(post).toContain("(continued in Gmail)");
    expect(byteLength(post)).toBeLessThan(EMAIL_TEXT_MAX_BYTES * 1.3);
    const cut = cutToBytes("aé", 2);
    expect(cut).toBe("a");
  });

  it("leaves out the link when the Message-ID is not valid", () => {
    expect(emailPost({ ...email, messageId: "<a b>" })).not.toContain(
      "Open in Gmail",
    );
  });

  it("ignores a link that is not exactly Gmail's, or is malformed", () => {
    expect(
      linkedMessageId("[x](https://evil.example/#search/rfc822msgid%3Aa@b)"),
    ).toBeUndefined();
    expect(
      linkedMessageId(
        "[x](https://mail.google.com/mail/#search/rfc822msgid%3Aa%20b%3Cc)",
      ),
    ).toBeUndefined();
    expect(
      linkedMessageId(
        "[x](https://mail.google.com/mail/#search/rfc822msgid%3A%E0%A4)",
      ),
    ).toBeUndefined();
    expect(() => gmailLink("a b")).toThrow();
  });

  it("writes dates in the local zone with its offset", () => {
    expect(isoDate(Date.UTC(2026, 0, 1, 0, 0), -300)).toBe(
      "2025-12-31 19:00 -05:00",
    );
  });

  it("escapes every markdown character it needs to", () => {
    expect(escapeMarkdown("a_b#c")).toBe("a\\_b\\#c");
  });
});

describe("email text from Buzz", () => {
  it("turns mentions, links and Buzz media into plain text", () => {
    expect(
      plainText(
        "Hi [@Ravi](nostr:npub1abc), see [the plan](https://x.com/p) ![f](https://relay.k2alpha.ai/media/abc.pdf)\nnostr:npub1zzz",
      ),
    ).toBe("Hi @Ravi, see the plan (https://x.com/p)");
  });

  it("turns HTML mail into text without running it", () => {
    const html =
      "<html><head><style>p{}</style><script>window.bad=1</script></head><body><p>Hello<br>there</p><div>Bye&nbsp;now</div></body></html>";
    expect(htmlToText(html)).toBe("Hello\nthere\nBye now");
    expect((window as unknown as { bad?: number }).bad).toBeUndefined();
  });
});

describe("replies", () => {
  it("adds one Re:", () => {
    expect(replySubject("RE: re: Invoice")).toBe("Re: Invoice");
    expect(replySubject("Invoice")).toBe("Re: Invoice");
  });

  it("splits address lists with quoted names", () => {
    expect(splitAddresses('"Doe, John" <j@x.com>; a@b.co,')).toEqual([
      '"Doe, John" <j@x.com>',
      "a@b.co",
    ]);
  });

  it("answers the sender, copies the others, never the person replying", () => {
    expect(
      replyRecipients(
        {
          from: "Aonami <bills@aonami.in>",
          replyTo: "",
          to: "Ranjan <ranjan@k2alpha.ai>, Ashish <ashish@k2alpha.ai>",
          cc: "accounts@aonami.in, bills@aonami.in",
        },
        ["ranjan@k2alpha.ai"],
      ),
    ).toEqual({
      to: ["Aonami <bills@aonami.in>"],
      cc: ["Ashish <ashish@k2alpha.ai>", "accounts@aonami.in"],
    });
  });

  it("honours Reply-To, and answers the original To when the person sent it", () => {
    expect(
      replyRecipients(
        { from: "a@x.com", replyTo: "desk@x.com", to: "me@k2alpha.ai", cc: "" },
        ["me@k2alpha.ai"],
      ),
    ).toEqual({ to: ["desk@x.com"], cc: [] });
    expect(
      replyRecipients(
        {
          from: "me@k2alpha.ai",
          replyTo: "",
          to: "client@c.com",
          cc: "x@c.com",
        },
        ["me@k2alpha.ai"],
      ),
    ).toEqual({ to: ["client@c.com"], cc: ["x@c.com"] });
  });
});
