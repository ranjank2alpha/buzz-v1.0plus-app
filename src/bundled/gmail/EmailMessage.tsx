import { useEffect, useRef, useState } from "react";
import {
  failure,
  type GoogleFailure,
} from "../../features/fork/google-account/api";
import type { ChannelMessage } from "../../features/relay/contracts";
import type { RelaySession } from "../../features/relay/session";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { Field } from "../../shared/design-system/ui/Field";
import { Input } from "../../shared/design-system/ui/Input";
import { Textarea } from "../../shared/design-system/ui/Textarea";
import { type EmailAttachment, gmail, sizeLabel } from "./api";
import styles from "./Gmail.module.css";
import { GmailProblem, GmailSearch } from "./GmailSearch";
import {
  linkedMessageId,
  plainText,
  postedSender,
  postedSubject,
  replyRecipients,
  replySubject,
} from "./text";

type Draft = {
  to: string;
  cc: string;
  subject: string;
  text: string;
  replyTo?: string;
  note?: string;
};

/** The first message of the thread this message is in. */
async function rootContent(message: ChannelMessage, session: RelaySession) {
  if (!message.threadRootId) return message.content;
  try {
    const [root] = await session.read(
      [{ ids: [message.threadRootId], limit: 1 }],
      {},
    );
    return root?.content ?? "";
  } catch {
    return "";
  }
}

/** The compose box's starting point: a reply when the thread began with a
 * posted email, else this message as a new email. */
export async function startDraft(
  message: ChannelMessage,
  session: RelaySession,
): Promise<Draft> {
  const text = plainText(message.content);
  const root = await rootContent(message, session);
  const original = linkedMessageId(root);
  if (!original) {
    const first = text.split("\n").find((line) => line.trim()) ?? "";
    return {
      to: "",
      cc: "",
      subject: first.length > 80 ? `${first.slice(0, 77)}…` : first,
      text,
    };
  }
  const subject = replySubject(postedSubject(root) ?? "");
  try {
    const found = await gmail.search(`rfc822msgid:${original}`);
    const hit = found.emails[0];
    if (hit) {
      const email = await gmail.message(hit.id);
      const people = replyRecipients(email, email.me ? [email.me] : []);
      return {
        to: people.to.join(", "),
        cc: people.cc.join(", "),
        subject: replySubject(email.subject || postedSubject(root) || ""),
        text,
        replyTo: original,
      };
    }
  } catch {
    // Not in this person's mailbox, or Gmail unreachable: use the post.
  }
  return {
    to: postedSender(root) ?? "",
    cc: "",
    subject,
    text,
    replyTo: original,
    note: "This email isn't in your Gmail, so To comes from the posted message and Cc is empty.",
  };
}

const gmailKey = (file: EmailAttachment) =>
  `${file.messageId}/${file.attachmentId}`;

/** A message action: send this message by email, or reply by email when the
 * thread began with a posted email. Native code confirms before sending. */
export function EmailMessage({
  message,
  session,
  close,
}: {
  message: ChannelMessage;
  session: RelaySession;
  close(): void;
}) {
  const [draft, setDraft] = useState<Draft>();
  const [buzzFiles, setBuzzFiles] = useState<ReadonlySet<string>>(
    () => new Set(message.attachments.map((file) => file.url)),
  );
  const [gmailFiles, setGmailFiles] = useState<
    ReadonlyMap<string, EmailAttachment>
  >(new Map());
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<GoogleFailure>();
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState(false);

  // Prepared once: a message re-rendered (a new reaction, say) must not
  // replace what the person has typed.
  const opened = useRef({ message, session });
  useEffect(() => {
    let live = true;
    const { message: original, session: at } = opened.current;
    void startDraft(original, at).then((value) => live && setDraft(value));
    return () => {
      live = false;
    };
  }, []);

  async function send() {
    if (!draft) return;
    setBusy(true);
    setError(undefined);
    setProblem(undefined);
    try {
      const result = await gmail.send({
        to: draft.to,
        cc: draft.cc,
        subject: draft.subject,
        text: draft.text,
        ...(draft.replyTo ? { replyTo: draft.replyTo } : {}),
        buzzFiles: message.attachments
          .filter((file) => buzzFiles.has(file.url))
          .flatMap((file) => {
            const source = session.media(file.url);
            return source
              ? [
                  {
                    source,
                    name: file.name ?? "attachment",
                    mime: file.mime ?? "application/octet-stream",
                  },
                ]
              : [];
          }),
        gmailFiles: [...gmailFiles.values()].map((file) => ({
          messageId: file.messageId,
          attachmentId: file.attachmentId,
          name: file.name,
          mime: file.mime,
        })),
      });
      if (result) setSent(true);
    } catch (cause) {
      const reason = failure(cause);
      if (reason.code === "reconnect" || reason.code === "scope")
        setProblem(reason);
      else setError(reason.message);
    } finally {
      setBusy(false);
    }
  }

  const reply = !!draft?.replyTo;
  const set = (patch: Partial<Draft>) =>
    setDraft((current) => (current ? { ...current, ...patch } : current));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      title={reply ? "Reply by email" : "Send by email"}
      description="Sent from your Gmail. You confirm it before it goes."
      size="wide"
      preventClose={busy}
      actions={
        sent ? (
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        ) : (
          <div className={styles.actions}>
            {error && (
              <span role="alert" className={styles.error}>
                {error}
              </span>
            )}
            <Button disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={busy || !draft || !draft.to.trim()}
              onClick={() => void send()}
            >
              {busy ? "Sending…" : "Send"}
            </Button>
          </div>
        )
      }
    >
      {sent ? (
        <p role="status">Sent. It is in your Gmail's Sent folder.</p>
      ) : !draft ? (
        <p role="status" className={styles.meta}>
          Preparing the email…
        </p>
      ) : (
        <div className={styles.stack}>
          {problem && (
            <GmailProblem
              problem={problem}
              onFixed={() => setProblem(undefined)}
            />
          )}
          {draft.note && <p className={styles.meta}>{draft.note}</p>}
          <Field label="To">
            <Input
              value={draft.to}
              onValueChange={(to) => set({ to })}
              placeholder="name@example.com, Name <name@example.com>"
            />
          </Field>
          <Field label="Cc" optional>
            <Input value={draft.cc} onValueChange={(cc) => set({ cc })} />
          </Field>
          <Field label="Subject">
            <Input
              value={draft.subject}
              onValueChange={(subject) => set({ subject })}
            />
          </Field>
          <Field label="Message">
            <Textarea
              value={draft.text}
              onChange={(event) => set({ text: event.target.value })}
              rows={8}
            />
          </Field>
          {(message.attachments.length > 0 || gmailFiles.size > 0) && (
            <div className={styles.files}>
              {message.attachments.map((file) => (
                <Checkbox
                  key={file.url}
                  size="sm"
                  checked={buzzFiles.has(file.url)}
                  onCheckedChange={(on) =>
                    setBuzzFiles((current) => {
                      const next = new Set(current);
                      if (on === true) next.add(file.url);
                      else next.delete(file.url);
                      return next;
                    })
                  }
                  label={`${file.name ?? "attachment"}${file.size ? ` · ${sizeLabel(file.size)}` : ""}`}
                />
              ))}
              {[...gmailFiles.values()].map((file) => (
                <Checkbox
                  key={gmailKey(file)}
                  size="sm"
                  checked
                  onCheckedChange={() =>
                    setGmailFiles((current) => {
                      const next = new Map(current);
                      next.delete(gmailKey(file));
                      return next;
                    })
                  }
                  label={`${file.name} · ${sizeLabel(file.size)} (from Gmail)`}
                />
              ))}
            </div>
          )}
          {adding ? (
            <GmailSearch
              initialQuery="has:attachment"
              placeholder="Find files in Gmail"
            >
              {(email) => (
                <div className={styles.files}>
                  {email.attachments.map((file) => (
                    <Checkbox
                      key={gmailKey(file)}
                      size="sm"
                      checked={gmailFiles.has(gmailKey(file))}
                      onCheckedChange={(on) =>
                        setGmailFiles((current) => {
                          const next = new Map(current);
                          if (on === true) next.set(gmailKey(file), file);
                          else next.delete(gmailKey(file));
                          return next;
                        })
                      }
                      label={`${file.name} · ${sizeLabel(file.size)}`}
                    />
                  ))}
                </div>
              )}
            </GmailSearch>
          ) : (
            <div className={styles.actions}>
              <Button size="sm" onClick={() => setAdding(true)}>
                Add files from Gmail
              </Button>
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
