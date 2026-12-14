import { useState } from "react";
import { Button } from "../../../shared/design-system/ui/Button";
import { failure, google } from "../google-account/api";

/** Fork (k2alpha, 1.0.17-2): on a draft file waiting for Google Drive, starts
 * the Google sign-in (as Gmail's dialogs do), then hands back so the waiting
 * files retry. Already allowed (connected from another file or Settings):
 * retries at once. */
export function DriveConnect({
  name,
  disabled,
  onConnected,
}: {
  name: string;
  disabled: boolean;
  onConnected(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function connect() {
    setBusy(true);
    setError(undefined);
    try {
      const status = await google.status();
      if (!status.drive) await google.connect();
      if ((await google.status()).drive) onConnected();
      else setError("Google Drive was not allowed. Try again.");
    } catch (cause) {
      setError(failure(cause).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        size="sm"
        disabled={disabled || busy}
        aria-label={`Connect Google Drive to send ${name}`}
        onClick={() => void connect()}
      >
        {busy ? "Waiting for Google sign-in…" : "Connect Google Drive"}
      </Button>
      {busy && (
        <Button size="sm" variant="ghost" onClick={() => void google.cancel()}>
          Cancel
        </Button>
      )}
      {error && <span role="alert">{error}</span>}
    </>
  );
}
