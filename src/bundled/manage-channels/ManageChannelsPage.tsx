import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { RelayData } from "../../features/relay/service";
import type { ChannelSummary } from "../../features/relay/contracts";
import { useRelayConnection } from "../../features/relay/react";
import { useIdentityNames } from "../../features/identity-names/react";
import { AlertDialog } from "../../shared/design-system/ui/AlertDialog";
import { Badge } from "../../shared/design-system/ui/Badge";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { SearchField } from "../../shared/design-system/ui/SearchField";
import {
  addToChannel,
  canAdd,
  canChangeAccess,
  listed,
  lockedReason,
  runBatch,
  setVisibility,
  type Action,
  type Result,
} from "./batch";
import styles from "./ManageChannels.module.css";

type Person = Readonly<{ pubkey: string; name: string }>;
type Batch = Readonly<{
  action: Action;
  channels: readonly string[];
  people: readonly Person[];
}>;

const noSubscribe = () => () => {};
const empty = () => undefined;

function profileName(content: string) {
  try {
    const profile = JSON.parse(content) as {
      display_name?: unknown;
      name?: unknown;
    };
    const name = profile.display_name || profile.name;
    return typeof name === "string" ? name : undefined;
  } catch {
    return undefined;
  }
}

/** Fork (k2alpha, 1.0.17-3): add people to, or change the privacy of,
 * several channels at once (design section 8). */
export function ManageChannelsPage({
  relay,
  person,
}: {
  relay: RelayData;
  /** Pre-chosen by a profile's Add to channels… */
  person?: string | undefined;
}) {
  const connection = useRelayConnection(relay);
  const session =
    connection.status === "ready" ? connection.session : undefined;
  const list = useSyncExternalStore(
    session?.channels.subscribeList ?? noSubscribe,
    session?.channels.list ?? empty,
    session?.channels.list ?? empty,
  );
  const name = useIdentityNames(session?.names);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [picking, setPicking] = useState(!!person);
  // A profile's Add to channels… opens the page with that person chosen; the
  // page is keyed by the person, so each opening starts here.
  const [people, setPeople] = useState<readonly Person[]>(() =>
    person
      ? [{ pubkey: person, name: name(person, `${person.slice(0, 8)}…`) }]
      : [],
  );
  const [confirm, setConfirm] = useState<"private" | "public">();
  const [batch, setBatch] = useState<Batch>();
  const [results, setResults] = useState<ReadonlyMap<string, Result>>(
    new Map(),
  );
  const running = useRef(false);
  const left = useRef(false);
  useEffect(
    () => () => {
      left.current = true;
    },
    [],
  );

  const channels = useMemo(
    () =>
      (list?.channels ?? [])
        .filter(listed)
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name)),
    [list],
  );
  if (!session) return <p className={styles.page}>Connecting…</p>;
  const details = session.channelDetails;
  const rules = (channel: ChannelSummary) => ({
    add: canAdd(session, channel),
    access: details.available && canChangeAccess(details, channel),
  });
  const shown = channels.filter((channel) =>
    channel.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const chosen = channels.filter((channel) => selected.has(channel.id));
  const addable = chosen.filter((channel) => rules(channel).add);
  const changeable = chosen.filter((channel) => rules(channel).access);
  const failed = [...results].filter(
    ([, result]) => result.status === "failed",
  );
  const busy = running.current;

  async function run(next: Batch) {
    if (running.current || !session) return;
    running.current = true;
    setBatch(next);
    const work =
      next.action === "add"
        ? (id: string) =>
            addToChannel(
              session.memberAdditions.add,
              id,
              next.people.map((chosen) => chosen.pubkey),
            )
        : (id: string) =>
            setVisibility(details, id, next.action as "private" | "public");
    await runBatch(
      next.channels,
      work,
      (id, result) => setResults((current) => new Map(current).set(id, result)),
      () => left.current,
    );
    running.current = false;
    setBatch((current) => current && { ...current });
  }

  const toggle = (id: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const label = (channel: ChannelSummary) => `#${channel.name}`;
  const target = confirm;
  const toChange = target
    ? changeable.filter(
        (channel) => (channel.private ? "private" : "public") !== target,
      )
    : [];
  const already = target
    ? changeable.filter(
        (channel) => (channel.private ? "private" : "public") === target,
      )
    : [];
  const starters =
    target === "private" ? toChange.filter((channel) => channel.autoJoin) : [];

  return (
    <section className={styles.page} aria-label="Manage channels">
      <h1 className="text-title">Manage channels</h1>
      <div className={styles.bar}>
        <div className={styles.grow}>
          <SearchField
            value={query}
            onValueChange={setQuery}
            label="Search channels"
            placeholder="Search channels"
          />
        </div>
        <Button
          size="sm"
          onClick={() =>
            setSelected(
              new Set([
                ...selected,
                ...shown
                  .filter((channel) => {
                    const rule = rules(channel);
                    return rule.add || rule.access;
                  })
                  .map((channel) => channel.id),
              ]),
            )
          }
        >
          Select all shown
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setSelected(new Set())}
        >
          Clear
        </Button>
      </div>
      <div className={styles.bar}>
        <span className={styles.meta} role="status">
          {selected.size} selected
        </span>
        <Button
          size="sm"
          disabled={busy || !addable.length}
          onClick={() => setPicking(true)}
        >
          Add people…
        </Button>
        <Button
          size="sm"
          disabled={busy || !changeable.length}
          onClick={() => setConfirm("private")}
        >
          Make private
        </Button>
        <Button
          size="sm"
          disabled={busy || !changeable.length}
          onClick={() => setConfirm("public")}
        >
          Make public
        </Button>
        {!busy && batch && failed.length > 0 && (
          <Button
            size="sm"
            variant="primary"
            onClick={() =>
              void run({ ...batch, channels: failed.map(([id]) => id) })
            }
          >
            Retry failed
          </Button>
        )}
      </div>
      {picking && (
        <PeoplePicker
          session={session}
          people={people}
          onChange={setPeople}
          channels={addable.length}
          skipped={chosen.length - addable.length}
          busy={busy}
          onCancel={() => setPicking(false)}
          onAdd={() => {
            setPicking(false);
            setResults(new Map());
            void run({
              action: "add",
              channels: addable.map((channel) => channel.id),
              people,
            });
          }}
        />
      )}
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">Channel</th>
            <th scope="col">Access</th>
            <th scope="col">Members</th>
            <th scope="col">Your role</th>
            <th scope="col">Result</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((channel) => {
            const rule = rules(channel);
            const usable = rule.add || rule.access;
            const result = results.get(channel.id);
            return (
              <tr key={channel.id}>
                <td>
                  <Checkbox
                    label={label(channel)}
                    description={usable ? undefined : lockedReason(channel)}
                    checked={selected.has(channel.id)}
                    disabled={!usable || busy}
                    onCheckedChange={(on) => toggle(channel.id, on)}
                  />
                </td>
                <td>{channel.private ? "Private" : "Public"}</td>
                <td>{channel.members?.length ?? "—"}</td>
                <td>{channel.viewerRole ?? "—"}</td>
                <td>
                  <ResultText result={result} name={name} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {target && (
        <AlertDialog
          title={`Make ${toChange.length} ${toChange.length === 1 ? "channel" : "channels"} ${target}?`}
          description={
            target === "public"
              ? "Everyone in the community will be able to find these channels, read their full history and post in them."
              : "People who are not members will lose access to these channels."
          }
          onClose={() => setConfirm(undefined)}
          actions={
            <>
              <Button variant="ghost" onClick={() => setConfirm(undefined)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={!toChange.length}
                onClick={() => {
                  setConfirm(undefined);
                  setResults(new Map());
                  void run({
                    action: target,
                    channels: toChange.map((channel) => channel.id),
                    people: [],
                  });
                }}
              >
                Confirm
              </Button>
            </>
          }
        >
          <ul className={styles.list}>
            {toChange.map((channel) => (
              <li key={channel.id}>{label(channel)}</li>
            ))}
          </ul>
          {starters.length > 0 && (
            <p>
              {starters.map(label).join(", ")}{" "}
              {starters.length === 1
                ? "is a starter channel"
                : "are starter channels"}
              : while private, new people aren't added automatically. Making it
              public again starts that again.
            </p>
          )}
          {already.length > 0 && (
            <p className={styles.meta}>
              Already {target}, left as they are:{" "}
              {already.map(label).join(", ")}
            </p>
          )}
          {chosen.length > changeable.length && (
            <p className={styles.meta}>
              Skipped, you aren't an owner or admin:{" "}
              {chosen
                .filter((channel) => !rules(channel).access)
                .map(label)
                .join(", ")}
            </p>
          )}
        </AlertDialog>
      )}
    </section>
  );
}

function ResultText({
  result,
  name,
}: {
  result: Result | undefined;
  name: (pubkey: string, fallback: string) => string;
}) {
  if (!result) return null;
  if (result.status === "waiting")
    return <span className="text-subtle">Waiting</span>;
  if (result.status === "running") return <span>Working…</span>;
  if (result.status === "done") return <Badge>Done</Badge>;
  if (result.status === "skipped")
    return <span className="text-subtle">{result.reason}</span>;
  return (
    <span role="alert">
      Failed: {result.error}
      {result.people &&
        [...result.people].map(([pubkey, error]) => (
          <span key={pubkey} className="block">
            {name(pubkey, `${pubkey.slice(0, 8)}…`)}: {error}
          </span>
        ))}
    </span>
  );
}

function PeoplePicker({
  session,
  people,
  onChange,
  channels,
  skipped,
  busy,
  onCancel,
  onAdd,
}: {
  session: NonNullable<ReturnType<RelayData["snapshot"]>["session"]>;
  people: readonly Person[];
  onChange(people: readonly Person[]): void;
  channels: number;
  skipped: number;
  busy: boolean;
  onCancel(): void;
  onAdd(): void;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<readonly Person[]>([]);
  useEffect(() => {
    const text = query.trim();
    if (!text) {
      setFound([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      session
        .searchProfiles(text, { limit: 8, signal: controller.signal })
        .then(
          (events) =>
            setFound(
              events.flatMap((event) => {
                const label = profileName(event.content);
                return label && event.pubkey !== session.viewer
                  ? [{ pubkey: event.pubkey, name: label }]
                  : [];
              }),
            ),
          () => {},
        );
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, session]);
  return (
    <section className={styles.picker} aria-label="Add people">
      <SearchField
        value={query}
        onValueChange={setQuery}
        label="Search people"
        placeholder="Search people by name"
      />
      {found.length > 0 && (
        <div className={styles.chips}>
          {found
            .filter(
              (person) =>
                !people.some((chosen) => chosen.pubkey === person.pubkey),
            )
            .map((person) => (
              <Button
                key={person.pubkey}
                size="sm"
                variant="ghost"
                onClick={() => onChange([...people, person])}
              >
                + {person.name}
              </Button>
            ))}
        </div>
      )}
      <fieldset className={styles.chips}>
        <legend className="sr-only">Chosen people</legend>
        {people.map((person) => (
          <Button
            key={person.pubkey}
            size="sm"
            aria-label={`Remove ${person.name}`}
            onClick={() =>
              onChange(
                people.filter((chosen) => chosen.pubkey !== person.pubkey),
              )
            }
          >
            {person.name} ✕
          </Button>
        ))}
      </fieldset>
      {skipped > 0 && (
        <p className={styles.meta}>
          {skipped} selected {skipped === 1 ? "channel lets" : "channels let"}{" "}
          you change privacy but not add people;{" "}
          {skipped === 1 ? "it is" : "they are"} skipped.
        </p>
      )}
      <div className={styles.bar}>
        <Button
          variant="primary"
          disabled={busy || !people.length || !channels}
          onClick={onAdd}
        >
          {channels
            ? `Add to ${channels} ${channels === 1 ? "channel" : "channels"}`
            : "Select channels to add people to"}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </section>
  );
}
