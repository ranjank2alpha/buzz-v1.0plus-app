import { useRef, useState } from "react";
import type { ComposerToolProps } from "../../features/conversation/contracts";
import { failure } from "../../features/fork/google-account/api";
import { EnvelopeIcon } from "../../shared/design-system/icons/index";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { type EmailAttachment, gmail, sizeLabel } from "./api";
import styles from "./Gmail.module.css";
import { GmailSearch } from "./GmailSearch";

const key = (file: EmailAttachment) => `${file.messageId}/${file.attachmentId}`;

/** In the composer: pick files from Gmail; they join the draft as a drop does.
 * Hidden where the draft cannot take files. */
export function AttachFromGmail({
  channelId,
  threadRootId,
  disabled,
  attachFiles,
}: ComposerToolProps) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<ReadonlyMap<string, EmailAttachment>>(
    new Map(),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Where the box was opened; files fetched after a move go nowhere.
  const opened = useRef({ channelId, threadRootId });
  const here = useRef({ channelId, threadRootId });
  here.current = { channelId, threadRootId };
  if (!attachFiles) return null;

  function toggle(file: EmailAttachment, on: boolean) {
    setPicked((current) => {
      const next = new Map(current);
      if (on) next.set(key(file), file);
      else next.delete(key(file));
      return next;
    });
  }
  async function attach() {
    if (!attachFiles || !picked.size) return;
    setBusy(true);
    setError(undefined);
    const files: File[] = [];
    const failed: string[] = [];
    for (const file of picked.values()) {
      try {
        files.push(await gmail.attachment(file));
      } catch (cause) {
        failed.push(`${file.name} (${failure(cause).message})`);
      }
    }
    setBusy(false);
    const moved =
      here.current.channelId !== opened.current.channelId ||
      here.current.threadRootId !== opened.current.threadRootId;
    if (moved) {
      setError("You moved to another conversation, so nothing was attached.");
      return;
    }
    if (files.length && !attachFiles(files)) {
      setError("The draft can't take files right now.");
      return;
    }
    if (failed.length) {
      setError(`Could not fetch ${failed.join("; ")}.`);
      setPicked(new Map());
      return;
    }
    setPicked(new Map());
    setOpen(false);
  }
  return (
    <>
      <IconButton
        size="toolbar"
        type="button"
        disabled={disabled}
        aria-label="Attach from Gmail"
        title="Attach from Gmail"
        icon={<EnvelopeIcon size={16} aria-hidden="true" />}
        onClick={() => {
          opened.current = { channelId, threadRootId };
          setError(undefined);
          setOpen(true);
        }}
      />
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy) setOpen(next);
        }}
        title="Attach from Gmail"
        description="Tick the files to add to your message."
        size="wide"
        height="stable"
        preventClose={busy}
        actions={
          <div className={styles.actions}>
            {error && (
              <span role="alert" className={styles.error}>
                {error}
              </span>
            )}
            <Button onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={busy || !picked.size}
              onClick={() => void attach()}
            >
              {busy
                ? "Fetching…"
                : picked.size
                  ? `Attach ${picked.size}`
                  : "Attach"}
            </Button>
          </div>
        }
      >
        {open && (
          <GmailSearch
            initialQuery="has:attachment"
            placeholder="e.g. from:aonami has:attachment"
          >
            {(email) =>
              email.attachments.length ? (
                <div className={styles.files}>
                  {email.attachments.map((file) => (
                    <Checkbox
                      key={key(file)}
                      size="sm"
                      checked={picked.has(key(file))}
                      onCheckedChange={(on) => toggle(file, on === true)}
                      label={`${file.name} · ${sizeLabel(file.size)}`}
                    />
                  ))}
                </div>
              ) : (
                <span className={styles.meta}>No attachments</span>
              )
            }
          </GmailSearch>
        )}
      </Dialog>
    </>
  );
}
