import { useEffect, useState } from "react";
import {
  failure,
  type GoogleFailure,
} from "../../features/fork/google-account/api";
import { prepareAttachment } from "../../features/messages/prepare-attachment";
import type { UploadedAttachment } from "../../features/relay/attachments";
import type { RelaySession } from "../../features/relay/session";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import {
  type EmailAttachment,
  type EmailDetail,
  gmail,
  sizeLabel,
} from "./api";
import styles from "./Gmail.module.css";
import { GmailProblem, GmailSearch } from "./GmailSearch";
import { byteLength, emailPost, htmlToText, isoDate } from "./text";

/** The relay refuses an event over 32 KB; the post leaves room for its tags. */
const POST_MAX_BYTES = 30 * 1024;

const key = (file: EmailAttachment) => file.attachmentId;

/** The channel menu's "Post an email here": pick an email from Gmail and post
 * it, with the files kept ticked, as one message in this channel. */
export function PostEmailPanel({
  session,
  channelId,
}: {
  session: RelaySession;
  channelId: string;
}) {
  // The email being opened; `attempt` reopens it after a reconnect.
  const [request, setRequest] = useState<{ id: string; attempt: number }>();
  const chosen = request?.id;
  const [email, setEmail] = useState<EmailDetail>();
  const [problem, setProblem] = useState<GoogleFailure>();
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [failedFile, setFailedFile] = useState<string>();
  const [posted, setPosted] = useState(false);

  useEffect(() => {
    if (!request) return;
    let live = true;
    setEmail(undefined);
    setProblem(undefined);
    gmail.message(request.id).then(
      (detail) => {
        if (!live) return;
        setEmail(detail);
        setKept(new Set(detail.attachments.map(key)));
      },
      (cause) => live && setProblem(failure(cause)),
    );
    return () => {
      live = false;
    };
  }, [request]);

  const uploads = session.attachments;
  if (!uploads)
    return (
      <div className={styles.panel}>
        <p className={styles.meta}>
          Uploads are unavailable on this connection.
        </p>
      </div>
    );

  async function post(skip?: string) {
    if (!email || !uploads) return;
    setBusy(true);
    setError(undefined);
    setFailedFile(undefined);
    const controller = new AbortController();
    const files = email.attachments.filter(
      (file) => kept.has(key(file)) && key(file) !== skip,
    );
    const uploaded: UploadedAttachment[] = [];
    try {
      for (const file of files) {
        try {
          const raw = await gmail.attachment(file);
          const ready = await prepareAttachment(raw, controller.signal);
          uploaded.push(
            await uploads.upload(ready, channelId, controller.signal),
          );
        } catch (cause) {
          setFailedFile(key(file));
          throw new Error(`${file.name}: ${failure(cause).message}`);
        }
      }
      const text = email.text ?? (email.html ? htmlToText(email.html) : "");
      const content = emailPost({
        subject: email.subject,
        from: email.from,
        dateMs: email.dateMs,
        text,
        messageId: email.messageId,
      });
      if (byteLength(content) > POST_MAX_BYTES)
        throw new Error(
          "This email is too long to post. Open it in Gmail instead.",
        );
      await session.messages.send(channelId, content, [], uploaded);
      setPosted(true);
      setRequest(undefined);
      setEmail(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : failure(cause).message);
    } finally {
      setBusy(false);
    }
  }

  if (chosen) {
    return (
      <div className={styles.panel}>
        <div className={styles.actions}>
          <Button disabled={busy} onClick={() => setRequest(undefined)}>
            Back to search
          </Button>
        </div>
        {problem ? (
          <GmailProblem
            problem={problem}
            onFixed={() =>
              setRequest((current) =>
                current
                  ? { ...current, attempt: current.attempt + 1 }
                  : current,
              )
            }
          />
        ) : !email ? (
          <p role="status" className={styles.meta}>
            Opening the email…
          </p>
        ) : (
          <div className={styles.stack}>
            <span className={styles.subject}>
              {email.subject || "(no subject)"}
            </span>
            <span className={styles.meta}>
              {email.from} · {isoDate(email.dateMs)}
            </span>
            <div className={styles.preview}>
              {email.text ??
                (email.html ? htmlToText(email.html) : "(no text)")}
            </div>
            {email.attachments.length > 0 && (
              <div className={styles.files}>
                {email.attachments.map((file) => (
                  <Checkbox
                    key={key(file)}
                    size="sm"
                    checked={kept.has(key(file))}
                    onCheckedChange={(on) =>
                      setKept((current) => {
                        const next = new Set(current);
                        if (on === true) next.add(key(file));
                        else next.delete(key(file));
                        return next;
                      })
                    }
                    label={`${file.name} · ${sizeLabel(file.size)}`}
                  />
                ))}
              </div>
            )}
            <p className={styles.meta}>
              Everyone in this channel will see the email and the ticked files.
            </p>
            <div className={styles.actions}>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => void post()}
              >
                {busy ? "Posting…" : "Post"}
              </Button>
              {failedFile && !busy && (
                <>
                  <Button onClick={() => void post()}>Retry</Button>
                  <Button onClick={() => void post(failedFile)}>
                    Post without it
                  </Button>
                </>
              )}
            </div>
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className={styles.panel}>
      {posted && (
        <p role="status" className={styles.meta}>
          Posted. Its thread is where to discuss it.
        </p>
      )}
      <GmailSearch initialQuery="in:inbox" placeholder="Search Gmail">
        {(summary) => (
          <div className={styles.actions}>
            <Button
              size="sm"
              onClick={() => {
                setPosted(false);
                setRequest({ id: summary.id, attempt: 0 });
              }}
            >
              Choose
            </Button>
            {summary.attachments.length > 0 && (
              <span className={styles.meta}>
                {summary.attachments.length} attachment
                {summary.attachments.length === 1 ? "" : "s"}
              </span>
            )}
          </div>
        )}
      </GmailSearch>
    </div>
  );
}
