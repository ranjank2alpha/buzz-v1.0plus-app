import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  failure,
  type GoogleFailure,
  google,
} from "../../features/fork/google-account/api";
import { Button } from "../../shared/design-system/ui/Button";
import { SearchField } from "../../shared/design-system/ui/SearchField";
import { type EmailSummary, gmail } from "./api";
import styles from "./Gmail.module.css";
import { isoDate } from "./text";

/** Why Gmail can't be used yet, with the way to fix it. */
export function GmailProblem({
  problem,
  onFixed,
}: {
  problem: GoogleFailure;
  onFixed(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const fixable = problem.code === "reconnect" || problem.code === "scope";
  async function connect() {
    setBusy(true);
    setError(undefined);
    try {
      await google.connect();
      onFixed();
    } catch (cause) {
      setError(failure(cause).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={styles.stack} role="alert">
      <p>{problem.message}</p>
      {fixable && (
        <div className={styles.actions}>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void connect()}
          >
            {busy
              ? "Waiting for Google sign-in…"
              : problem.code === "scope"
                ? "Reconnect Google"
                : "Connect Google account"}
          </Button>
          {busy && <Button onClick={() => void google.cancel()}>Cancel</Button>}
        </div>
      )}
      {error && <p className={styles.error}>{error}</p>}
    </div>
  );
}

/** A Gmail search box and its results; `children` renders each email's own
 * controls (attachments to tick, a Choose button). */
export function GmailSearch({
  initialQuery,
  placeholder,
  children,
}: {
  initialQuery: string;
  placeholder: string;
  children(email: EmailSummary): ReactNode;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [emails, setEmails] = useState<readonly EmailSummary[]>([]);
  const [next, setNext] = useState<string | null>();
  const [status, setStatus] = useState<"idle" | "loading" | "ready">("idle");
  const [problem, setProblem] = useState<GoogleFailure>();
  const run = useRef(0);
  const search = useCallback(
    async (text: string, pageToken?: string | null) => {
      const id = ++run.current;
      setStatus("loading");
      setProblem(undefined);
      try {
        const page = await gmail.search(text, pageToken);
        if (id !== run.current) return;
        setEmails((current) =>
          pageToken ? [...current, ...page.emails] : page.emails,
        );
        setNext(page.nextPageToken ?? null);
        setStatus("ready");
      } catch (cause) {
        if (id !== run.current) return;
        setProblem(failure(cause));
        setStatus("ready");
      }
    },
    [],
  );
  useEffect(() => {
    void search(initialQuery);
  }, [search, initialQuery]);
  return (
    <div className={styles.stack}>
      <form
        className={styles.searchRow}
        onSubmit={(event) => {
          event.preventDefault();
          void search(query);
        }}
      >
        <SearchField
          value={query}
          onValueChange={setQuery}
          label="Search Gmail"
          placeholder={placeholder}
        />
        <Button type="submit" disabled={status === "loading"}>
          Search
        </Button>
      </form>
      {problem ? (
        <GmailProblem problem={problem} onFixed={() => void search(query)} />
      ) : status === "loading" && !emails.length ? (
        <p role="status" className={styles.meta}>
          Searching Gmail…
        </p>
      ) : !emails.length && status === "ready" ? (
        <p className={styles.meta}>No emails match.</p>
      ) : (
        <ul className={styles.list} aria-label="Emails">
          {emails.map((email) => (
            <li key={email.id} className={styles.email}>
              <span className={styles.subject}>
                {email.subject || "(no subject)"}
              </span>
              <span className={styles.meta}>
                {email.from} · {isoDate(email.dateMs)}
              </span>
              {email.snippet && (
                <span className={styles.meta}>{email.snippet}</span>
              )}
              {children(email)}
            </li>
          ))}
        </ul>
      )}
      {next && !problem && (
        <Button
          disabled={status === "loading"}
          onClick={() => void search(query, next)}
        >
          {status === "loading" ? "Loading…" : "More"}
        </Button>
      )}
    </div>
  );
}
