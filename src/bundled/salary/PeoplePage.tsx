import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { knownAgentPubkeys } from "../../features/agents/known";
import { readMembers } from "../../features/fork/roster";
import { useIdentityNames } from "../../features/identity-names/react";
import { selectProfiles } from "../../features/relay/profile-selection";
import type { RelaySession } from "../../features/relay/session";
import { AlertDialog } from "../../shared/design-system/ui/AlertDialog";
import { Badge } from "../../shared/design-system/ui/Badge";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { Tabs } from "../../shared/design-system/ui/Tabs";
import { dayName, rupees, slipsPdf } from "./documents";
import { PayTab } from "./PayTab";
import { type Account, newPerson, PersonDialog } from "./PersonDialog";
import type { Entries } from "./pay";
import { DownloadButton, localDay, messageOf, Statement } from "./parts";
import { monthsBetween, payIn, tagIn } from "./payroll";
import type { Person } from "./records";
import styles from "./Salary.module.css";
import type { PeopleSnapshot, PeopleStore, RestorePlan } from "./store";
import { TemplateTab } from "./TemplateTab";

const TABS = [
  { value: "people", label: "People master" },
  { value: "template", label: "Salary template" },
  { value: "pay", label: "Pay salaries" },
  { value: "statements", label: "Statements" },
] as const;
type Tab = (typeof TABS)[number]["value"];

const noSubscribe = () => () => {};
const noAgents = () => undefined;
const noProfiles = new Map();
const profilesNone = () => noProfiles;

/** People in the community who aren't agents, by name. Undefined until who
 * they are is known: choosing a bare key could pay the wrong person. */
function useAccounts(session: RelaySession) {
  const [members, setMembers] = useState<readonly string[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string>();
  const [tries, setTries] = useState(0);
  useEffect(() => {
    void tries;
    setError(undefined);
    const controller = new AbortController();
    const { signal } = controller;
    (async () => {
      const list = await readMembers(session, signal);
      if (!list) throw new Error("This community keeps no member list.");
      await session.profiles.ensure(list, "foreground");
      if (signal.aborted) return;
      setMembers(list);
      setReady(true);
    })().catch((cause: unknown) => {
      if (!signal.aborted) setError(messageOf(cause));
    });
    return () => controller.abort();
  }, [session, tries]);
  const selection = useMemo(
    () => selectProfiles(session.profiles, [...members]),
    [session, members],
  );
  const profiles = useSyncExternalStore(
    selection?.subscribe ?? noSubscribe,
    selection?.snapshot ?? profilesNone,
    selection?.snapshot ?? profilesNone,
  );
  const library = useSyncExternalStore(
    session.agentChoices.subscribe ?? noSubscribe,
    session.agentChoices.snapshot ?? noAgents,
    session.agentChoices.snapshot ?? noAgents,
  );
  const name = useIdentityNames(session.names);
  const accounts = useMemo(() => {
    const agents = knownAgentPubkeys(profiles, library);
    const named = members
      .filter((pubkey) => !agents.has(pubkey))
      .map((pubkey) => ({
        pubkey,
        name: name(pubkey, `${pubkey.slice(0, 8)}…`),
      }));
    const count = new Map<string, number>();
    for (const item of named)
      count.set(item.name, (count.get(item.name) ?? 0) + 1);
    return named
      .map((item) =>
        // Two people with one name must be told apart.
        (count.get(item.name) ?? 0) > 1
          ? { ...item, name: `${item.name} (${item.pubkey.slice(0, 8)}…)` }
          : item,
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [members, profiles, library, name]);
  return {
    accounts: ready ? accounts : undefined,
    error,
    retry: () => setTries((count) => count + 1),
  };
}

/** Fork (My Salary, design section 13): payroll, for founders only. */
export function PeoplePage({
  store,
  session,
  entries: kept,
}: {
  store: PeopleStore;
  session: RelaySession;
  /** Outlives the page, so leaving it loses nothing typed. */
  entries: { current: Entries };
}) {
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.snapshot,
    store.snapshot,
  );
  const [tab, setTab] = useState<Tab>("people");
  const [entries, setEntries] = useState<Entries>(kept.current);
  const { accounts, error: rosterError, retry } = useAccounts(session);
  useEffect(() => {
    store.refresh().catch(() => {});
  }, [store]);
  const month = localDay().slice(0, 7);
  const first = snapshot.people.reduce(
    (earliest, { start }) =>
      start.slice(0, 7) < earliest ? start.slice(0, 7) : earliest,
    month,
  );
  const months = useMemo(() => monthsBetween(first, month), [first, month]);
  const changeEntries = (change: (entries: Entries) => Entries) => {
    kept.current = change(kept.current);
    setEntries(kept.current);
  };

  return (
    <section className={styles.page} aria-label="People">
      <div className={`${styles.bar} ${styles.spread}`}>
        <h1 className="text-title">People</h1>
        <span role="status" className={styles.meta}>
          {snapshot.status === "loading"
            ? "Reading…"
            : snapshot.waiting
              ? `Sending… ${snapshot.outstanding || "More"} to go. The relay takes only so many a minute, so keep Buzz open.`
              : snapshot.busy
                ? "Working…"
                : snapshot.outstanding > 0
                  ? `${snapshot.outstanding} still to be sent. Buzz keeps trying.`
                  : ""}
        </span>
      </div>
      {snapshot.status === "error" && (
        <div role="alert" className={styles.bar}>
          <p className={styles.problem}>
            The salary records could not all be read, so nothing can be saved or
            paid. {snapshot.error}
          </p>
          <Button
            size="sm"
            disabled={snapshot.busy}
            onClick={() => void store.refresh().catch(() => {})}
          >
            Try again
          </Button>
        </div>
      )}
      {snapshot.sendError && snapshot.outstanding > 0 && (
        <p role="alert" className={styles.problem}>
          Not everything was sent: {snapshot.sendError}
        </p>
      )}
      {snapshot.replaced.length > 0 && (
        <div role="alert" className={styles.bar}>
          <p className={styles.problem}>
            Another founder saved {snapshot.replaced.join(", ")} at the same
            moment as you, and theirs was kept. Check it and make your change
            again.
          </p>
          <Button size="sm" onClick={() => store.dismissReplaced()}>
            Dismiss
          </Button>
        </div>
      )}
      {snapshot.status !== "loading" && (
        <>
          <Tabs
            variant="panel"
            size="sm"
            label="People"
            value={tab}
            onValueChange={setTab}
            items={TABS}
          />
          {tab === "people" && (
            <Master
              store={store}
              snapshot={snapshot}
              accounts={accounts}
              rosterError={rosterError}
              onRetryRoster={retry}
              months={months}
            />
          )}
          {tab === "template" && (
            <TemplateTab store={store} snapshot={snapshot} />
          )}
          {tab === "pay" && (
            <PayTab
              store={store}
              snapshot={snapshot}
              entries={entries}
              onEntries={changeEntries}
              months={months}
            />
          )}
          {tab === "statements" && <Statements snapshot={snapshot} />}
        </>
      )}
    </section>
  );
}

function Master({
  store,
  snapshot,
  accounts,
  rosterError,
  onRetryRoster,
  months,
}: {
  store: PeopleStore;
  snapshot: PeopleSnapshot;
  accounts: readonly Account[] | undefined;
  rosterError: string | undefined;
  onRetryRoster: () => void;
  months: readonly string[];
}) {
  const [editing, setEditing] =
    useState<Readonly<{ person: Person; rev: number }>>();
  const month = months.at(-1) ?? "";
  const slipsOf = (id: string) =>
    [...snapshot.slips.values()]
      .map(({ data }) => data)
      .filter(({ personId }) => personId === id)
      .sort((a, b) => (a.month < b.month ? -1 : 1));
  return (
    <section className={styles.stack} aria-label="People master">
      <div>
        <Button
          size="sm"
          disabled={snapshot.busy || snapshot.status !== "ready"}
          onClick={() =>
            setEditing({
              person: newPerson(
                crypto.randomUUID().replaceAll("-", ""),
                localDay(),
              ),
              rev: 0,
            })
          }
        >
          Add person
        </Button>
      </div>
      {snapshot.unconfirmed.length > 0 && !snapshot.busy && (
        <p role="alert" className={styles.problem}>
          {snapshot.unconfirmed.join(", ")}: not confirmed as saved yet. Buzz
          keeps trying, so don't enter it again.
        </p>
      )}
      {rosterError && (
        <div role="alert" className={styles.bar}>
          <p className={styles.problem}>
            Buzz accounts can't be listed. {rosterError}
          </p>
          <Button size="sm" onClick={onRetryRoster}>
            Try again
          </Button>
        </div>
      )}
      {snapshot.people.length ? (
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Tag</th>
                <th scope="col">Start</th>
                <th scope="col">Exit</th>
                <th scope="col" className={styles.number}>
                  Pay now
                </th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {snapshot.people.map((person) => {
                const at =
                  person.start.slice(0, 7) > month
                    ? person.start.slice(0, 7)
                    : month;
                const tag = tagIn(person, at)?.tag;
                const pay = payIn(person, at);
                const slips = slipsOf(person.id);
                return (
                  <tr key={person.id}>
                    <td>{person.name}</td>
                    <td>
                      <Badge>{tag ?? "None"}</Badge>
                    </td>
                    <td>{dayName(person.start)}</td>
                    <td>{person.exit ? dayName(person.exit) : ""}</td>
                    <td className={styles.number}>
                      {tag === "Consultant"
                        ? ""
                        : pay
                          ? `${rupees(pay)} ${tag === "Intern" ? "a month" : "a year"}`
                          : "Not set"}
                    </td>
                    <td>
                      <div className={styles.bar}>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Edit ${person.name}`}
                          disabled={
                            snapshot.busy || snapshot.status !== "ready"
                          }
                          onClick={() =>
                            setEditing({
                              person,
                              rev: store.personRev(person.id),
                            })
                          }
                        >
                          Edit
                        </Button>
                        {slips.length > 0 && (
                          <DownloadButton
                            make={() => ({
                              file: slipsPdf(slips),
                              name: `Salary slips, ${person.name}.pdf`,
                            })}
                          >
                            Save all slips
                          </DownloadButton>
                        )}
                      </div>
                      {person.exit && slips.length > 0 && (
                        <p className={styles.meta}>
                          Send them these before you remove them from Buzz.
                        </p>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        snapshot.status === "ready" && <p>Nobody has been added yet.</p>
      )}
      <Backup store={store} snapshot={snapshot} />
      {editing && (
        <PersonDialog
          key={editing.person.id}
          person={editing.person}
          isNew={editing.rev === 0}
          others={snapshot.people}
          accounts={accounts}
          unlisted={!!rosterError}
          slips={slipsOf(editing.person.id).length}
          months={months}
          onClose={() => setEditing(undefined)}
          onSave={async (person) => {
            await store.savePerson(person, editing.rev);
            setEditing(undefined);
          }}
        />
      )}
    </section>
  );
}

function Backup({
  store,
  snapshot,
}: {
  store: PeopleStore;
  snapshot: PeopleSnapshot;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [plan, setPlan] =
    useState<Readonly<{ file: unknown; plan: RestorePlan }>>();
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const count = (type: string) =>
    plan?.plan.records.filter((record) => record.type === type).length ?? 0;
  return (
    <section className={styles.stack} aria-label="Backup">
      <h2 className="text-label">Backup</h2>
      <p className={styles.meta}>
        Salaries are kept on the Buzz relay, which K2alpha does not run. Save a
        backup after each month's salaries. The file is not locked: anyone who
        opens it can read every salary.
      </p>
      <div className={styles.bar}>
        {snapshot.status === "ready" && (
          <DownloadButton
            make={() => ({
              file: new Blob([JSON.stringify(store.backup(), null, 1)], {
                type: "application/json",
              }),
              name: `People backup ${localDay()}.json`,
            })}
          >
            Save backup
          </DownloadButton>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={snapshot.busy || snapshot.status !== "ready"}
          onClick={() => input.current?.click()}
        >
          Restore from a backup…
        </Button>
        <input
          ref={input}
          type="file"
          accept="application/json,.json"
          hidden
          aria-label="Backup file"
          onChange={(event) => {
            const chosen = event.target.files?.[0];
            event.target.value = "";
            setError(undefined);
            setMessage(undefined);
            if (!chosen) return;
            chosen
              .text()
              .then((text) => {
                const file: unknown = JSON.parse(text);
                setPlan({ file, plan: store.planRestore(file) });
              })
              .catch((cause: unknown) =>
                setError(
                  cause instanceof SyntaxError
                    ? "This is not a People backup file."
                    : messageOf(cause),
                ),
              );
          }}
        />
        <span role="status">{message}</span>
      </div>
      {error && (
        <p role="alert" className={styles.problem}>
          {error}
        </p>
      )}
      {plan && (
        <AlertDialog
          title={
            plan.plan.records.length
              ? "Restore from this backup?"
              : "Nothing to restore"
          }
          description={
            plan.plan.records.length
              ? `Missing or older here: ${count("person")} people, ${count("slip")} salary slips, ${count("template")} template.`
              : "Everything in this file is already here."
          }
          onClose={() => setPlan(undefined)}
          actions={
            <>
              <Button variant="ghost" onClick={() => setPlan(undefined)}>
                {plan.plan.records.length ? "Cancel" : "Close"}
              </Button>
              {plan.plan.records.length > 0 && (
                <Button
                  variant="primary"
                  onClick={() => {
                    setPlan(undefined);
                    store.restore(plan.file).then(
                      (done) => done && setMessage("Restored."),
                      (cause: unknown) => setError(messageOf(cause)),
                    );
                  }}
                >
                  Restore
                </Button>
              )}
            </>
          }
        >
          {plan.plan.differ > 0 && (
            <p>
              {plan.plan.differ} salary{" "}
              {plan.plan.differ === 1 ? "slip differs" : "slips differ"} from
              what was paid here. Those are left as they are.
            </p>
          )}
        </AlertDialog>
      )}
    </section>
  );
}

function Statements({ snapshot }: { snapshot: PeopleSnapshot }) {
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const slips = useMemo(
    () => [...snapshot.slips.values()].map(({ data }) => data),
    [snapshot.slips],
  );
  const names = new Map(
    slips.map((slip) => [
      slip.personId,
      snapshot.people.find(({ id }) => id === slip.personId)?.name ??
        slip.person.name,
    ]),
  );
  return (
    <Statement
      everyone
      slips={slips.filter(({ personId }) => !left.has(personId))}
    >
      <div className={styles.bar}>
        {[...names]
          .sort(([, a], [, b]) => a.localeCompare(b))
          .map(([id, name]) => (
            <Checkbox
              key={id}
              label={name}
              checked={!left.has(id)}
              onCheckedChange={(on) =>
                setLeft((current) => {
                  const next = new Set(current);
                  if (on) next.delete(id);
                  else next.add(id);
                  return next;
                })
              }
            />
          ))}
      </div>
    </Statement>
  );
}
