import { useCallback, useEffect, useState } from "react";
import { Button } from "../../../shared/design-system/ui/Button";
import { failure, google } from "./api";

type State =
  | { kind: "loading" | "connecting" | "disconnected" }
  | { kind: "connected"; gmail: boolean; drive: boolean }
  | { kind: "unavailable"; reason: string };

/** Settings → Google account: this computer's one Google connection, used by
 * Google Meet, Gmail and Google Drive. */
export function GoogleAccountSettings() {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [error, setError] = useState<string>();
  const refresh = useCallback(() => {
    google.status().then(
      (status) =>
        setState(
          status.connected
            ? { kind: "connected", gmail: status.gmail, drive: status.drive }
            : { kind: "disconnected" },
        ),
      (cause) =>
        setState({ kind: "unavailable", reason: failure(cause).message }),
    );
  }, []);
  useEffect(refresh, [refresh]);

  async function run(action: () => Promise<void>, connecting = false) {
    setError(undefined);
    if (connecting) setState({ kind: "connecting" });
    try {
      await action();
    } catch (cause) {
      setError(failure(cause).message);
    }
    refresh();
  }

  return (
    <section style={{ display: "grid", gap: "var(--space-3)" }}>
      <p>
        Your Google account on this computer starts a Google Meet from any
        conversation, attaches files from Gmail, posts an email into a channel
        and sends a message by email. Nothing comes from or goes to Gmail unless
        you choose it, and every email is confirmed before it is sent.
      </p>
      <p>
        Files too large for Buzz go to a Buzz uploads folder in your Google
        Drive, and the message links to them. Anyone in your organization with
        the link can open them. Buzz can see only the files it put there.
      </p>
      <p>
        While you are connected, plugins installed in Buzz can read your mail.
        Install only plugins you trust.
      </p>
      {state.kind === "unavailable" ? (
        <p role="status">{state.reason}</p>
      ) : (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "var(--space-3)",
            flexWrap: "wrap",
          }}
        >
          <span role="status">
            {state.kind === "loading"
              ? "Checking…"
              : state.kind === "connecting"
                ? "Waiting for Google sign-in in your browser…"
                : state.kind !== "connected"
                  ? "Not connected."
                  : state.gmail && state.drive
                    ? "Google account connected."
                    : `Connected without ${[
                        !state.gmail && "Gmail",
                        !state.drive && "Google Drive",
                      ]
                        .filter(Boolean)
                        .join(" and ")}. Reconnect to use ${
                        state.gmail || state.drive ? "it" : "them"
                      }.`}
          </span>
          {state.kind === "connected" && !(state.gmail && state.drive) && (
            <Button
              variant="primary"
              onClick={() => void run(google.connect, true)}
            >
              Reconnect
            </Button>
          )}
          {state.kind === "connected" && (
            <Button onClick={() => void run(google.disconnect)}>
              Disconnect
            </Button>
          )}
          {state.kind === "disconnected" && (
            <Button
              variant="primary"
              onClick={() => void run(google.connect, true)}
            >
              Connect Google account
            </Button>
          )}
          {state.kind === "connecting" && (
            <Button onClick={() => void google.cancel()}>Cancel</Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" style={{ color: "var(--text-danger)" }}>
          {error}
        </p>
      )}
    </section>
  );
}
