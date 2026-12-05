import { useCallback, useEffect, useState } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import { meet, message } from "./api";

type State =
  | { kind: "loading" }
  | { kind: "connected" | "disconnected" }
  | { kind: "connecting" }
  | { kind: "unavailable"; reason: string };

/** Settings → Google Meet: connect or remove this computer's Google account. */
export function MeetSettings() {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [error, setError] = useState<string>();
  const refresh = useCallback(() => {
    meet.status().then(
      (connected) =>
        setState({ kind: connected ? "connected" : "disconnected" }),
      (cause) => setState({ kind: "unavailable", reason: message(cause) }),
    );
  }, []);
  useEffect(refresh, [refresh]);

  async function connect() {
    setError(undefined);
    setState({ kind: "connecting" });
    try {
      await meet.connect();
    } catch (cause) {
      setError(message(cause));
    }
    refresh();
  }
  async function disconnect() {
    setError(undefined);
    try {
      await meet.disconnect();
    } catch (cause) {
      setError(message(cause));
    }
    refresh();
  }

  return (
    <section style={{ display: "grid", gap: "var(--space-3)" }}>
      <p>
        Start a Google Meet from any conversation with the camera button in its
        header. The call runs on Google’s network. Each person connects their
        own Google account on each computer.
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
              : state.kind === "connected"
                ? "Google account connected."
                : state.kind === "connecting"
                  ? "Waiting for Google sign-in in your browser…"
                  : "Not connected."}
          </span>
          {state.kind === "connected" && (
            <Button onClick={() => void disconnect()}>Disconnect</Button>
          )}
          {state.kind === "disconnected" && (
            <Button variant="primary" onClick={() => void connect()}>
              Connect Google account
            </Button>
          )}
          {state.kind === "connecting" && (
            <Button onClick={() => void meet.cancel()}>Cancel</Button>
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
