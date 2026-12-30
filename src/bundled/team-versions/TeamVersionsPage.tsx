import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { RelayData } from "../../features/relay/service";
import type { Profile } from "../../features/relay/contracts";
import { useRelayConnection } from "../../features/relay/react";
import { readEnvelopes } from "../../features/fork/envelopes";
import { readMembers } from "../../features/fork/roster";
import { selectProfiles } from "../../features/relay/profile-selection";
import { knownAgentPubkeys } from "../../features/agents/known";
import { useIdentityNames } from "../../features/identity-names/react";
import { Badge } from "../../shared/design-system/ui/Badge";
import { Button } from "../../shared/design-system/ui/Button";
import {
  compareVersions,
  newestPerDevice,
  platformLabel,
  WINDOW_DAYS,
  type Report,
} from "./versions";
import styles from "./TeamVersions.module.css";

type Loaded = Readonly<{
  reports: readonly Report[];
  /** Undefined when the community keeps no list, null when it can't be read. */
  members: readonly string[] | undefined | null;
  latest: string | undefined;
}>;

const noSubscribe = () => () => {};
const noAgents = () => undefined;
const none: ReadonlyMap<string, Profile> = new Map();
// One value every time: a new one each read never settles.
const noProfiles = () => none;

/** Fork (k2alpha, 1.0.19-1): which Buzz version each person runs, read from
 * the reports addressed to the viewer (design section 7). */
export function TeamVersionsPage({ relay }: { relay: RelayData }) {
  const connection = useRelayConnection(relay);
  const session =
    connection.status === "ready" ? connection.session : undefined;
  const viewer = connection.viewer;
  const [loaded, setLoaded] = useState<Loaded>();
  const [error, setError] = useState<string>();
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!session || !viewer) return;
    void refresh;
    const controller = new AbortController();
    setError(undefined);
    (async () => {
      const now = Math.floor(Date.now() / 1000);
      const [envelopes, members, latest] = await Promise.all([
        readEnvelopes(
          session.readRemote,
          viewer,
          { since: now - WINDOW_DAYS * 86_400 },
          controller.signal,
        ),
        readMembers(session, controller.signal).catch(() => null),
        invoke<string | null>("k2_latest_release").catch(() => null),
      ]);
      const reports = await invoke<Report[]>("k2_version_open", {
        events: envelopes,
      });
      if (!controller.signal.aborted)
        setLoaded({
          reports: newestPerDevice(reports),
          members,
          latest: latest ?? undefined,
        });
    })().catch((cause: unknown) => {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not read the reports.",
        );
    });
    return () => controller.abort();
  }, [session, viewer, refresh]);

  const people = useMemo(
    () => [
      ...new Set([
        ...(loaded?.reports.map((report) => report.pubkey) ?? []),
        ...(loaded?.members ?? []),
      ]),
    ],
    [loaded],
  );
  useEffect(() => {
    // Names and agent flags come from profiles this page may be first to need.
    if (session && people.length)
      session.profiles.ensure(people, "foreground").catch(() => {});
  }, [session, people]);
  const selection = useMemo(
    () => (session ? selectProfiles(session.profiles, people) : undefined),
    [session, people],
  );
  const profiles = useSyncExternalStore(
    selection?.subscribe ?? noSubscribe,
    selection?.snapshot ?? noProfiles,
    selection?.snapshot ?? noProfiles,
  );
  const library = useSyncExternalStore(
    session?.agentChoices.subscribe ?? noSubscribe,
    session?.agentChoices.snapshot ?? noAgents,
    session?.agentChoices.snapshot ?? noAgents,
  );
  const agents = useMemo(
    () => knownAgentPubkeys(profiles, library),
    [profiles, library],
  );
  const name = useIdentityNames(session?.names);

  if (!session) return <p className={styles.page}>Connecting…</p>;
  const latest = loaded?.latest;
  const behind = (report: Report) =>
    !!latest && compareVersions(report.version, latest) < 0;
  const label = (pubkey: string) => name(pubkey, `${pubkey.slice(0, 8)}…`);
  const rows = [...(loaded?.reports ?? [])]
    .filter((report) => !agents.has(report.pubkey))
    .sort(
      (a, b) =>
        Number(behind(b)) - Number(behind(a)) ||
        label(a.pubkey).localeCompare(label(b.pubkey)),
    );
  const reported = new Set(rows.map((row) => row.pubkey));
  const silent = (loaded?.members ?? [])
    .filter(
      (pubkey) =>
        pubkey !== viewer && !agents.has(pubkey) && !reported.has(pubkey),
    )
    .sort((a, b) => label(a).localeCompare(label(b)));

  return (
    <section className={styles.page} aria-label="Team versions">
      <div className={styles.bar}>
        <h1 className="text-title">Team versions</h1>
        <Button size="sm" onClick={() => setRefresh((value) => value + 1)}>
          Refresh
        </Button>
        <span className={styles.meta} role="status">
          {error
            ? ""
            : !loaded
              ? "Reading reports…"
              : latest
                ? `Latest release: ${latest}`
                : "The latest release could not be read, so nobody is marked Behind."}
        </span>
      </div>
      {error && <p role="alert">{error}</p>}
      {loaded && (
        <>
          {rows.length ? (
            <table className={styles.table}>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Version</th>
                  <th scope="col">Computer</th>
                  <th scope="col">Last seen</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.pubkey}:${row.platform}`}>
                    <td>{label(row.pubkey)}</td>
                    <td>
                      {row.version} {behind(row) && <Badge>Behind</Badge>}
                    </td>
                    <td>{platformLabel(row.platform)}</td>
                    <td>{new Date(row.at * 1000).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>No reports yet.</p>
          )}
          {loaded.members === null ? (
            <p role="alert">
              The member list could not be read, so people who haven't reported
              are missing here. Choose Refresh to try again.
            </p>
          ) : loaded.members === undefined ? (
            <p className={styles.meta}>
              This community keeps no member list, so people who haven't
              reported can't be shown.
            </p>
          ) : (
            silent.length > 0 && (
              <section aria-label="Not reported">
                <h2 className="text-label">Not reported</h2>
                <p className={styles.meta}>
                  No report in {WINDOW_DAYS} days: their Buzz may be older than
                  this feature, or they haven't opened it.
                </p>
                <ul className={styles.list}>
                  {silent.map((pubkey) => (
                    <li key={pubkey}>{label(pubkey)}</li>
                  ))}
                </ul>
              </section>
            )
          )}
        </>
      )}
    </section>
  );
}
