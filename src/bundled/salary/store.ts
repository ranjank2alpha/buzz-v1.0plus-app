/** Fork (My Salary, design section 13): reading and sending sealed records.
 * Founders hold everything; employees hold their slips. */
import type { VerifiedEvent } from "nostr-tools";
import type { ReadFilter, RelayEvent } from "../../features/relay/events";
import { readEnvelopes } from "../../features/fork/envelopes";
import {
  isPaid,
  latest,
  newerFirst,
  parseRecord,
  type PeopleRecord,
  type Person,
  type PersonRecord,
  type Receipt,
  type ReceiptsRecord,
  type SlipData,
  type SlipRecord,
  slipKey,
  type Template,
  type TemplateRecord,
} from "./records";

const OPEN_BATCH = 500;
const RECEIPTS_PER_RECORD = 30;
/** "sent" receipts are written this often, so little is sent again if the
 * rest is interrupted. */
const NOTE_EVERY = 15;
/** The relay stores 60 events a minute from one person, chat included. */
export const SENDS_PER_MINUTE = 40;
const MINUTE = 60_000;
/** How long another founder's app gets to finish its own delivery. */
export const SETTLE_MS = 10 * 60_000;

export type SalarySession = Readonly<{
  readRemote(
    filters: readonly ReadFilter[],
    options: { signal: AbortSignal },
  ): Promise<readonly RelayEvent[]>;
  k2PublishEnvelope(event: VerifiedEvent, signal: AbortSignal): Promise<string>;
}>;
export type Opened = Readonly<{ sent: number; record: unknown }>;
export type SalaryHost = Readonly<{
  open(events: readonly RelayEvent[]): Promise<readonly Opened[]>;
  seal(to: string, record: PeopleRecord): Promise<VerifiedEvent>;
  approve(
    purpose: "pay" | "restore",
    records: readonly SlipRecord[],
  ): Promise<boolean>;
}>;
export type Clock = Readonly<{
  now(): number;
  uid(): string;
  wait(ms: number, signal: AbortSignal): Promise<void>;
}>;
const systemClock: Clock = {
  now: () => Date.now(),
  uid: () => crypto.randomUUID().replaceAll("-", ""),
  wait: (ms, signal) =>
    new Promise((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", stop);
        resolve();
      }, ms);
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    }),
};

/** Every record sealed to `viewer`, or a failure: never a partial answer. */
export async function readRecords(
  session: SalarySession,
  host: SalaryHost,
  viewer: string,
  founders: readonly string[],
  signal: AbortSignal,
): Promise<readonly Readonly<{ sent: number; record: PeopleRecord }>[]> {
  const all = await readEnvelopes(
    session.readRemote,
    viewer,
    // What is paid must never be judged from a copy that lags behind.
    { authors: [...founders], consistency: "strong" },
    signal,
  );
  const records: { sent: number; record: PeopleRecord }[] = [];
  for (let at = 0; at < all.length; at += OPEN_BATCH)
    for (const { sent, record } of await host.open(
      all.slice(at, at + OPEN_BATCH),
    )) {
      const parsed = parseRecord(record);
      if (parsed) records.push({ sent, record: parsed });
    }
  signal.throwIfAborted();
  return records;
}

export type SlipState =
  /** The relay may or may not have it; the same record is retried. */
  | "checking"
  /** On the relay for the founders; the person's copy is on its way. */
  | "sending"
  | "sent";
export type HeldSlip = Readonly<{ data: SlipData; state: SlipState }>;

export type PeopleSnapshot = Readonly<{
  status: "loading" | "ready" | "error";
  error?: string | undefined;
  /** Work in progress; nothing can be saved or paid meanwhile. */
  busy: boolean;
  /** Paused so as not to go over the relay's limit. */
  waiting: boolean;
  /** Copies still to be sent, and why the last try stopped. */
  outstanding: number;
  sendError?: string | undefined;
  /** Saves the relay has not confirmed yet, by name. */
  unconfirmed: readonly string[];
  people: readonly Person[];
  template: Template | undefined;
  /** By `slipKey`. */
  slips: ReadonlyMap<string, HeldSlip>;
  /** Keys a receipt names but the relay no longer has. */
  lost: ReadonlySet<string>;
  /** Net pay on each slip two founders made for one key; one counts. */
  doubled: ReadonlyMap<string, readonly number[]>;
  /** Saves of this founder's that another's replaced at the same moment. */
  replaced: readonly string[];
}>;

const EMPTY: PeopleSnapshot = {
  status: "loading",
  busy: false,
  waiting: false,
  outstanding: 0,
  unconfirmed: [],
  people: [],
  template: undefined,
  slips: new Map(),
  lost: new Set(),
  doubled: new Map(),
  replaced: [],
};

/** Proof the relay does not have it. A refusal alone is not: the relay can
 * answer with an error after storing. */
const neverSent = (cause: unknown) =>
  (cause as { sent?: unknown } | null)?.sent === false;
/** How long the relay asked us to wait, when it is worth waiting for. */
function askedToWait(cause: unknown) {
  const reason = (cause as { reason?: unknown } | null)?.reason;
  if (typeof reason !== "string" || !reason.startsWith("rate-limited:"))
    return undefined;
  const seconds = Number(/retry in (\d+)s/.exec(reason)?.[1] ?? 60);
  return seconds <= 120 ? (seconds + 1) * 1000 : undefined;
}
function messageOf(cause: unknown) {
  // The relay's own words, less its machine prefix ("invalid: ").
  const reason = (cause as { reason?: unknown } | null)?.reason;
  if (typeof reason === "string") {
    const words = reason.replace(/^[a-z-]+:\s*/, "").trim();
    if (words) return `The relay refused it: ${words}.`;
  }
  return cause instanceof Error
    ? cause.message
    : typeof cause === "string"
      ? cause
      : "Something went wrong.";
}

export type Backup = Readonly<{
  k2: "people-backup";
  at: number;
  records: readonly PeopleRecord[];
}>;
export type RestorePlan = Readonly<{
  records: readonly (PersonRecord | TemplateRecord | SlipRecord)[];
  /** Slips in the file that differ from the ones held; never sent. */
  differ: number;
}>;

type Job = Readonly<{ record: PeopleRecord; to: string }>;

export function createPeopleStore({
  session,
  host,
  viewer,
  founders,
  clock = systemClock,
}: {
  session: SalarySession;
  host: SalaryHost;
  viewer: string;
  founders: readonly string[];
  clock?: Clock;
}) {
  const lifetime = new AbortController();
  const listeners = new Set<() => void>();
  let snapshot = EMPTY;
  /** On the relay, by uid. */
  let held = new Map<string, PeopleRecord>();
  /** What each reader was sent since the record was last restored:
   * uid, then account. */
  let receipts = new Map<string, Map<string, "sending" | "sent">>();
  /** Slips any receipt names, by uid. */
  let named = new Map<string, string>();
  /** When a record's envelope was signed here or read, in milliseconds. */
  const arrived = new Map<string, number>();
  /** The relay accepted these from this session; a read that misses one is
   * behind, and never undoes it. */
  const accepted = new Map<string, PeopleRecord>();
  /** Made here; the relay has not confirmed the founder's own copy. */
  const pending = new Map<string, PeopleRecord>();
  /** Of those, the ones a send may have reached the relay for. */
  const unsure = new Set<string>();
  /** The last word sent to an account about My Salary: whose, and whether
   * it shows. */
  let shown = new Map<string, Readonly<{ id: string; show: boolean }>>();
  /** This founder's own saves, to notice one another founder's replaced. */
  const saved = new Map<string, PersonRecord | TemplateRecord>();
  /** Sent, but no receipt says so on the relay yet. */
  const unnoted = new Map<string, Receipt>();
  /** When the last sends went out. */
  const sends: number[] = [];
  /** Sends that failed, so they go last the next time. */
  const trouble = new Map<string, number>();
  /** The newest `at` on a receipt or member record. Theirs only ever rises,
   * so a corrected clock can't reorder them. */
  let lastNoted = 0;
  let queue: Promise<unknown> = Promise.resolve();

  const others = founders.filter((key) => key !== viewer);
  const stateOf = (uid: string, to: string) => receipts.get(uid)?.get(to);

  function set(change: Partial<PeopleSnapshot>) {
    snapshot = { ...snapshot, ...change };
    for (const listener of [...listeners]) listener();
  }

  /** One thing at a time, so a save never runs across a delivery. */
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(async () => {
      lifetime.signal.throwIfAborted();
      set({ busy: true });
      try {
        return await work();
      } finally {
        if (!lifetime.signal.aborted) set({ busy: false });
      }
    });
    queue = run.catch(() => {});
    return run;
  }

  const known = () => [...held.values(), ...pending.values()];
  function ofType<T extends PeopleRecord["type"]>(type: T) {
    return known().filter(
      (record): record is Extract<PeopleRecord, { type: T }> =>
        record.type === type,
    );
  }

  /** Whether any account but a founder's was, or was about to be, sent it. */
  const reachedPerson = (uid: string) =>
    [...(receipts.get(uid)?.keys() ?? [])].some((to) => !founders.includes(to));
  const age = (record: PeopleRecord) =>
    clock.now() - (arrived.get(record.uid) ?? record.at);

  /** The one slip that counts per person and month, and those still open
   * because two founders paid at once. */
  function chooseSlips() {
    const byKey = new Map<string, SlipRecord[]>();
    for (const record of ofType("slip")) {
      const list = byKey.get(record.key);
      if (list) list.push(record);
      else byKey.set(record.key, [record]);
    }
    const chosen = new Map<string, SlipRecord>();
    const undecided = new Set<string>();
    const doubled = new Map<string, readonly number[]>();
    for (const [key, list] of byKey) {
      list.sort(
        (a, b) =>
          Number(reachedPerson(b.uid)) - Number(reachedPerson(a.uid)) ||
          a.at - b.at ||
          (a.uid < b.uid ? -1 : 1),
      );
      const [first, second] = list;
      if (!first) continue;
      chosen.set(key, first);
      if (!second) continue;
      doubled.set(
        key,
        list.map(({ data }) => data.net),
      );
      if (
        !reachedPerson(first.uid) &&
        list.some((record) => age(record) < SETTLE_MS)
      )
        undecided.add(key);
    }
    return { chosen, undecided, doubled };
  }

  /** Someone with a slip can't be removed, even by a founder who hadn't yet
   * seen it. */
  function currentPeople(records = ofType("person")) {
    const paid = new Set(ofType("slip").map(({ data }) => data.personId));
    return [...latest(records).values()].filter(
      ({ data }) => !data.removed || paid.has(data.id),
    );
  }
  /** As the relay confirmed them: nothing is sent to an account on a save
   * that may not have happened. */
  const confirmedPeople = () =>
    currentPeople(ofType("person").filter(({ uid }) => !pending.has(uid)));
  const currentTemplate = () => latest(ofType("template")).get("template");

  function founderJobs(): Job[] {
    // Slips first: a new founder never sees someone before what they were
    // already paid.
    const wanted: PeopleRecord[] = [
      ...ofType("slip"),
      ...[currentTemplate()].filter((record) => record !== undefined),
      ...latest(ofType("person")).values(),
    ];
    return wanted
      .filter((record) => !pending.has(record.uid) && ours(record))
      .flatMap((record) =>
        others
          .filter((to) => stateOf(record.uid, to) !== "sent")
          .map((to) => ({ record, to })),
      );
  }
  /** Another founder's app is given time to send its own records first. */
  const ours = (record: PeopleRecord) =>
    record.by === viewer ||
    accepted.has(record.uid) ||
    age(record) >= SETTLE_MS;

  function personJobs(): Job[] {
    const { chosen, undecided } = chooseSlips();
    const accounts = new Map(
      confirmedPeople().map(({ data }) => [data.id, data.pubkey]),
    );
    return [...chosen.values()].flatMap((record) => {
      const to = accounts.get(record.data.personId);
      return to &&
        !pending.has(record.uid) &&
        !undecided.has(record.key) &&
        ours(record) &&
        stateOf(record.uid, to) !== "sent"
        ? [{ record, to }]
        : [];
    });
  }

  /** Accounts that need telling whether My Salary shows. */
  function memberJobs() {
    const wanted = new Map<string, Readonly<{ id: string; show: boolean }>>();
    const people = confirmedPeople();
    const slips = chooseSlips().chosen;
    const hasSlip = new Set(
      [...slips.values()].map(({ data }) => data.personId),
    );
    for (const { data } of people)
      wanted.set(data.pubkey, {
        id: data.id,
        show: isPaid(data) || hasSlip.has(data.id),
      });
    for (const [to] of shown)
      if (!wanted.has(to)) wanted.set(to, { id: "none", show: false });
    return [...wanted]
      .filter(([to, { id, show }]) => {
        const told = shown.get(to);
        return (told?.show ?? false) !== show || (show && told?.id !== id);
      })
      .map(([to, { id, show }]) => ({ to, id, show }));
  }

  function project() {
    const { chosen, undecided, doubled } = chooseSlips();
    const accounts = new Map(
      confirmedPeople().map(({ data }) => [data.id, data.pubkey]),
    );
    const slips = new Map<string, HeldSlip>();
    for (const [key, record] of chosen) {
      const to = accounts.get(record.data.personId);
      slips.set(key, {
        data: record.data,
        state: pending.has(record.uid)
          ? "checking"
          : !undecided.has(key) && to && stateOf(record.uid, to) === "sent"
            ? "sent"
            : "sending",
      });
    }
    const lost = new Set([...named.values()].filter((key) => !chosen.has(key)));
    const newest = new Map<string, PersonRecord | TemplateRecord>([
      ...latest(ofType("person")),
      ...latest(ofType("template")),
    ]);
    set({
      people: currentPeople()
        .map(({ data }) => data)
        .sort((a, b) => a.name.localeCompare(b.name)),
      template: currentTemplate()?.data,
      slips,
      lost,
      doubled,
      unconfirmed: [...pending.values()].flatMap((record) =>
        record.type === "person"
          ? [record.data.name]
          : record.type === "template"
            ? ["Salary template"]
            : [],
      ),
      replaced: [...saved.values()]
        .filter((mine) => {
          const now = newest.get(mine.key);
          return now?.rev === mine.rev && now.uid !== mine.uid;
        })
        .map((mine) =>
          mine.type === "person" ? mine.data.name : "the Salary template",
        ),
      outstanding:
        pending.size +
        [...slips.values()].filter(({ state }) => state === "sending").length +
        founderJobs().length +
        memberJobs().length,
    });
  }

  function takeReceipts(items: Iterable<Receipt>) {
    for (const { type, key, uid, to, state } of items) {
      if (type === "member") {
        const [word, id = ""] = key.split(":");
        shown.set(to, { id, show: word === "show" });
        continue;
      }
      if (type === "slip") named.set(uid, key);
      if (state === "restored") {
        // Whatever was sent before, the relay had lost it.
        receipts.delete(uid);
        continue;
      }
      const sent = receipts.get(uid) ?? new Map();
      if (sent.get(to) !== "sent") sent.set(to, state);
      receipts.set(uid, sent);
    }
  }

  async function load() {
    const opened = await readRecords(
      session,
      host,
      viewer,
      founders,
      lifetime.signal,
    );
    held = new Map(accepted);
    for (const { sent, record } of opened) {
      held.set(record.uid, record);
      const at = arrived.get(record.uid);
      if (at === undefined || sent * 1000 < at)
        arrived.set(record.uid, sent * 1000);
      pending.delete(record.uid);
      unsure.delete(record.uid);
    }
    receipts = new Map();
    named = new Map();
    shown = new Map();
    const lists = [...held.values()].filter(
      (record): record is ReceiptsRecord => record.type === "receipts",
    );
    lastNoted = [...held.values()].reduce(
      (newest, { type, at }) =>
        type === "receipts" || type === "member"
          ? Math.max(newest, at)
          : newest,
      lastNoted,
    );
    lists.sort((a, b) => a.at - b.at || (a.uid < b.uid ? -1 : 1));
    for (const record of lists) takeReceipts(record.data.items);
    takeReceipts(unnoted.values());
    project();
  }

  async function pause(ms: number) {
    set({ waiting: true });
    try {
      await clock.wait(ms, lifetime.signal);
    } finally {
      if (!lifetime.signal.aborted) set({ waiting: false });
    }
  }
  /** Seals and sends one copy, no faster than the relay takes them. A
   * failure with `sent: false` proves the relay does not have it. */
  async function publish(record: PeopleRecord, to: string) {
    for (let tries = 0; ; tries++) {
      const [oldest] = sends;
      if (sends.length >= SENDS_PER_MINUTE && oldest !== undefined) {
        const wait = oldest + MINUTE - clock.now();
        if (wait > 0) await pause(Math.min(wait, MINUTE));
        sends.shift();
      }
      sends.push(clock.now());
      // Sealed only now: the relay refuses one signed long before.
      const event = await host.seal(to, record).catch((cause: unknown) => {
        throw Object.assign(new Error(messageOf(cause)), { sent: false });
      });
      try {
        await session.k2PublishEnvelope(
          event,
          AbortSignal.any([lifetime.signal, AbortSignal.timeout(30_000)]),
        );
        return;
      } catch (cause) {
        const wait = askedToWait(cause);
        if (wait === undefined || tries === 2) throw cause;
        await pause(wait);
      }
    }
  }

  /** The founder's own copy: once the relay has it, the record exists. */
  async function keep(record: PeopleRecord) {
    pending.set(record.uid, record);
    try {
      await publish(record, viewer);
    } catch (cause) {
      // A retry can't prove that an earlier, unsure send failed.
      if (!neverSent(cause)) unsure.add(record.uid);
      else if (!unsure.has(record.uid)) pending.delete(record.uid);
      throw cause;
    }
    unsure.delete(record.uid);
    pending.delete(record.uid);
    accepted.set(record.uid, record);
    held.set(record.uid, record);
    arrived.set(record.uid, arrived.get(record.uid) ?? clock.now());
  }

  /** Keeps each, and says why by uid for those it could not. */
  async function keepAll(records: readonly PeopleRecord[]) {
    const failures = new Map<string, unknown>();
    let silent = 0;
    let last: unknown;
    for (const record of records) {
      // Offline, most likely: each of the rest would only wait to fail.
      if (silent >= 3) {
        failures.set(record.uid, last);
        continue;
      }
      try {
        await keep(record);
        silent = 0;
      } catch (cause) {
        lifetime.signal.throwIfAborted();
        failures.set(record.uid, cause);
        last = cause;
        // A refusal is an answer: it says nothing about the others.
        const answered = (cause as { reason?: unknown } | null)?.reason;
        silent = answered ? 0 : silent + 1;
      }
    }
    return failures;
  }

  function make<T extends PeopleRecord["type"], D>(
    type: T,
    key: string,
    rev: number,
    data: D,
  ) {
    let at = clock.now();
    if (type === "receipts" || type === "member") {
      at = Math.max(at, lastNoted + 1);
      lastNoted = at;
    }
    return {
      k2: "people",
      v: 1,
      type,
      key,
      uid: clock.uid(),
      rev,
      at,
      by: viewer,
      data,
    } as unknown as Extract<PeopleRecord, { type: T }>;
  }

  async function note(items: readonly Receipt[]) {
    for (let at = 0; at < items.length; at += RECEIPTS_PER_RECORD) {
      const batch = items.slice(at, at + RECEIPTS_PER_RECORD);
      const record = make("receipts", "receipts", 1, { items: batch });
      await publish(record, viewer);
      accepted.set(record.uid, record);
      held.set(record.uid, record);
      for (const to of others) {
        // These must reach every founder before what they announce happens:
        // "sending" is what stops a second slip for the same month. A lost
        // "sent" only means a second copy of the same record.
        const told = publish(record, to);
        await (batch.some(({ state }) => state !== "sent")
          ? told
          : told.catch(() => {}));
      }
      takeReceipts(batch);
    }
  }
  const receipt = (
    record: PeopleRecord,
    to: string,
    state: Receipt["state"],
  ): Receipt => ({
    type: record.type,
    key: record.key,
    uid: record.uid,
    to,
    state,
  });

  /** Sends whatever is missing, in the order the design gives. One that
   * fails never holds up the others; the first failure is thrown at the end. */
  async function deliver() {
    let failure: { cause: unknown } | undefined;
    let failures = 0;
    const attempt = async (key: string, work: () => Promise<void>) => {
      // Offline, most likely: no use trying everyone.
      if (failures >= 3) return;
      try {
        await work();
        trouble.delete(key);
      } catch (cause) {
        lifetime.signal.throwIfAborted();
        trouble.set(key, (trouble.get(key) ?? 0) + 1);
        failures++;
        failure ??= { cause };
      }
    };
    /** Whatever failed before goes last, so it never blocks the rest. */
    const calmFirst = <T>(items: readonly T[], keyOf: (item: T) => string) =>
      [...items].sort(
        (a, b) => (trouble.get(keyOf(a)) ?? 0) - (trouble.get(keyOf(b)) ?? 0),
      );
    const noted = (key: string, item: Receipt) => {
      unnoted.set(key, item);
      takeReceipts([item]);
    };
    const flush = async () => {
      const batch = [...unnoted];
      if (!batch.length) return;
      try {
        await note(batch.map(([, item]) => item));
        for (const [key, item] of batch)
          if (unnoted.get(key) === item) unnoted.delete(key);
      } catch (cause) {
        lifetime.signal.throwIfAborted();
        failures++;
        failure ??= { cause };
      }
      project();
    };
    const jobKey = ({ record, to }: Job) => `${record.uid}>${to}`;
    const run = async (jobs: readonly Job[]) => {
      for (const job of calmFirst(jobs, jobKey)) {
        await attempt(jobKey(job), async () => {
          await publish(job.record, job.to);
          noted(jobKey(job), receipt(job.record, job.to, "sent"));
        });
        if (failures < 3 && unnoted.size >= NOTE_EVERY) await flush();
      }
      // Whatever else failed: what was sent must be noted.
      await flush();
    };
    await flush();
    for (const record of calmFirst([...pending.values()], ({ uid }) => uid))
      await attempt(record.uid, () => keep(record));
    await run(founderJobs());
    // A few at a time, reading again before each: this can take minutes, and
    // meanwhile another computer may have paid, sent or changed an account.
    const tried = new Set<string>();
    while (
      failures < 3 &&
      personJobs().some((job) => !tried.has(jobKey(job)))
    ) {
      await load();
      // Nothing goes to a person until every founder's copy is there.
      const waiting = new Set(founderJobs().map(({ record }) => record.uid));
      const jobs = calmFirst(
        personJobs().filter(
          (job) => !waiting.has(job.record.uid) && !tried.has(jobKey(job)),
        ),
        jobKey,
      ).slice(0, NOTE_EVERY);
      if (!jobs.length) break;
      for (const job of jobs) tried.add(jobKey(job));
      const unannounced = jobs.filter(
        ({ record, to }) => stateOf(record.uid, to) === undefined,
      );
      if (unannounced.length)
        await note(
          unannounced.map(({ record, to }) => receipt(record, to, "sending")),
        );
      await run(jobs);
    }
    for (const { to, id, show } of calmFirst(memberJobs(), ({ to }) => to))
      await attempt(to, async () => {
        const record = make("member", id, 1, { show });
        await publish(record, to);
        noted(`member>${to}`, {
          type: "member",
          key: `${show ? "show" : "hide"}:${id}`,
          uid: record.uid,
          to,
          state: "sent",
        });
      });
    await flush();
    if (failure) throw failure.cause;
  }

  /** Delivery that reports trouble on the page instead of failing the work
   * that came before it. */
  async function tryDeliver() {
    try {
      await deliver();
      set({ sendError: undefined });
    } catch (cause) {
      if (lifetime.signal.aborted) throw cause;
      set({ sendError: messageOf(cause) });
    } finally {
      project();
    }
  }

  async function refresh() {
    try {
      await load();
      set({ status: "ready", error: undefined });
    } catch (cause) {
      if (!lifetime.signal.aborted)
        set({ status: "error", error: messageOf(cause) });
      throw cause;
    }
  }

  /** Saves over exactly the version that was opened. False when the relay
   * has not confirmed it yet; it is retried as the same record. */
  async function save(
    type: "person" | "template",
    key: string,
    opened: number,
    data: Person | Template,
  ): Promise<boolean> {
    await refresh();
    const newest = () =>
      latest<PersonRecord | TemplateRecord>(ofType(type)).get(key);
    const now = newest();
    if ((now?.rev ?? 0) !== opened)
      throw new Error(
        now && (pending.has(now.uid) || accepted.has(now.uid))
          ? "You already saved a newer version of this. Close it and open it again."
          : "Someone else saved this since you opened it. Close it, look at the new version and make your change again.",
      );
    if (
      "pubkey" in data &&
      !data.removed &&
      currentPeople().some(
        ({ data: other }) => other.id !== key && other.pubkey === data.pubkey,
      )
    )
      throw new Error(
        "Someone else in People master already has this Buzz account.",
      );
    if (
      "removed" in data &&
      data.removed &&
      [...snapshot.slips.keys(), ...snapshot.lost].some((slip) =>
        slip.startsWith(`${key}:`),
      )
    )
      throw new Error("They have a salary slip, so they can't be removed.");
    const record = make(type, key, opened + 1, data) as
      | PersonRecord
      | TemplateRecord;
    try {
      await keep(record);
    } catch (cause) {
      if (pending.has(record.uid)) saved.set(key, record);
      project();
      if (!pending.has(record.uid)) throw cause;
      return false;
    }
    saved.set(key, record);
    // Saved: trouble from here on shows on the page, not as a failed save.
    // Reading again once every founder has a copy shows a simultaneous save
    // to at least one of the two; the other sees it on a later read.
    await tryDeliver();
    await refresh().catch(() => {});
    if (newest()?.uid !== record.uid) {
      saved.delete(key);
      project();
      throw new Error(
        "Another founder saved this at the same moment, and theirs was kept. Check it and make your change again.",
      );
    }
    return true;
  }

  const revOf = (type: "person" | "template", key: string) =>
    latest<PersonRecord | TemplateRecord>(ofType(type)).get(key)?.rev ?? 0;

  /** What restoring `file` would send, against what is held now. */
  function planRestore(file: unknown): RestorePlan {
    const backup = file as Backup | null;
    if (backup?.k2 !== "people-backup" || !Array.isArray(backup.records))
      throw new Error("This is not a People backup file.");
    const records: (PersonRecord | TemplateRecord | SlipRecord)[] = [];
    let differ = 0;
    for (const value of backup.records) {
      const record = parseRecord(value);
      if (!record) throw new Error("This backup file is damaged.");
      if (record.type === "slip") {
        const mine = chooseSlips().chosen.get(record.key);
        if (!mine) records.push(record);
        else if (mine.uid !== record.uid) differ++;
      } else if (record.type === "person" || record.type === "template") {
        const mine = latest<PersonRecord | TemplateRecord>(
          ofType(record.type),
        ).get(record.key);
        if (!mine || (mine.uid !== record.uid && newerFirst(record, mine) < 0))
          records.push(record);
      }
    }
    return { records, differ };
  }

  return {
    snapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Reads everything, then sends what is missing. */
    refresh: () =>
      serial(async () => {
        await refresh();
        await tryDeliver();
      }),
    /** The version to pass back when saving. */
    personRev: (id: string) => revOf("person", id),
    templateRev: () => revOf("template", "template"),
    savePerson: (person: Person, opened: number) =>
      serial(() => save("person", person.id, opened, person)),
    saveTemplate: (template: Template, opened: number) =>
      serial(() => save("template", "template", opened, template)),

    /** Pays: `check` runs on what the relay holds now and returns the slips,
     * or throws when the page showed something else. False if declined. */
    pay: (check: (now: PeopleSnapshot) => readonly SlipData[]) =>
      serial(async () => {
        await refresh();
        const slips = check(snapshot);
        const unpaid = () => {
          for (const { personId, month, person } of slips) {
            const key = slipKey(personId, month);
            if (snapshot.slips.has(key) || snapshot.lost.has(key))
              throw new Error(`${person.name} is already paid for this month.`);
          }
        };
        unpaid();
        const records = slips.map((data) =>
          make("slip", slipKey(data.personId, data.month), 1, data),
        );
        if (!records.length || !(await host.approve("pay", records)))
          return false;
        // The question can stay open for long.
        try {
          await refresh();
          unpaid();
          if (JSON.stringify(check(snapshot)) !== JSON.stringify(slips))
            throw new Error("Something changed while you were being asked.");
        } catch (cause) {
          throw new Error(`Nobody was marked as paid. ${messageOf(cause)}`);
        }
        const failures = await keepAll(records);
        project();
        // Retries the unsure ones once and sends out everything kept.
        await tryDeliver();
        const names = (list: readonly SlipRecord[]) =>
          list.map(({ data }) => data.person.name).join(", ");
        const missing = records.filter(({ uid }) => !held.has(uid));
        const checking = missing.filter(({ uid }) => pending.has(uid));
        const unsent = missing.filter(({ uid }) => !pending.has(uid));
        if (missing.length)
          throw new Error(
            [
              unsent[0] &&
                `Not paid: ${names(unsent)}. ${messageOf(failures.get(unsent[0].uid))}`,
              checking.length &&
                `Not confirmed yet: ${names(checking)}. Buzz keeps checking, so don't enter them again.`,
            ]
              .filter(Boolean)
              .join(" "),
          );
        const { chosen } = chooseSlips();
        const beaten = records.filter(
          ({ key, uid }) => chosen.get(key)?.uid !== uid,
        );
        if (beaten.length)
          throw new Error(
            `Another founder paid ${names(beaten)} at the same moment, and their slip counts. Check that the money was not sent twice.`,
          );
        return true;
      }),

    backup(): Backup {
      return {
        k2: "people-backup",
        at: clock.now(),
        records: [
          ...latest(ofType("person")).values(),
          ...[currentTemplate()].filter((record) => record !== undefined),
          ...chooseSlips().chosen.values(),
        ],
      };
    },
    planRestore,
    restore: (file: unknown) =>
      serial(async () => {
        await refresh();
        const { records } = planRestore(file);
        const slips = records.filter(
          (record): record is SlipRecord => record.type === "slip",
        );
        if (slips.length && !(await host.approve("restore", slips)))
          return false;
        if (!records.length) return true;
        let failure: unknown;
        const bring = async (
          list: readonly RestorePlan["records"][number][],
        ) => {
          if (!list.length) return 0;
          // Written first, so an interrupted restore still sends every copy
          // again: older receipts say nothing about what the relay has now.
          const uids = new Set(list.map(({ uid }) => uid));
          for (const [job, { uid }] of unnoted)
            if (uids.has(uid)) unnoted.delete(job);
          await note(list.map((record) => receipt(record, "", "restored")));
          [failure] = (await keepAll(list)).values();
          return list.filter(({ uid }) => !held.has(uid)).length;
        };
        // People first: a slip must go to the account they have now.
        let missing = await bring(
          records.filter(({ type }) => type !== "slip"),
        );
        if (!missing) missing = await bring(slips);
        else missing += slips.length;
        if (missing) project();
        else await tryDeliver();
        if (missing)
          throw new Error(
            `${missing} of ${records.length} could not be restored. Restore the same file again. ${messageOf(failure)}`,
          );
        return true;
      }),
    /** The founder has seen what another's save replaced. */
    dismissReplaced() {
      saved.clear();
      project();
    },
    close() {
      lifetime.abort();
      listeners.clear();
    },
  };
}
export type PeopleStore = ReturnType<typeof createPeopleStore>;

export type MySalarySnapshot = Readonly<{
  /** Whether the person has a My Salary page. */
  show: boolean;
  loaded: boolean;
  error?: string | undefined;
  /** Newest month first. */
  slips: readonly SlipData[];
}>;

/** What one person was sent. */
export function createMySalaryStore({
  session,
  host,
  viewer,
  founders,
}: {
  session: SalarySession;
  host: Pick<SalaryHost, "open"> & Partial<SalaryHost>;
  viewer: string;
  founders: readonly string[];
}) {
  const lifetime = new AbortController();
  const listeners = new Set<() => void>();
  let snapshot: MySalarySnapshot = { show: false, loaded: false, slips: [] };
  let reading: Promise<void> | undefined;
  function set(next: MySalarySnapshot) {
    snapshot = next;
    for (const listener of [...listeners]) listener();
  }
  async function read() {
    try {
      const opened = await readRecords(
        session,
        host as SalaryHost,
        viewer,
        founders,
        lifetime.signal,
      );
      const slips = new Map<string, { sent: number; record: SlipRecord }>();
      let member: { id: string; at: number; show: boolean } | undefined;
      for (const { sent, record } of opened) {
        if (record.type === "member") {
          if (!member || record.at >= member.at)
            member = {
              id: record.key,
              at: record.at,
              show: record.data.show,
            };
        } else if (record.type === "slip") {
          // The copy that reached them first is the one they were shown.
          const had = slips.get(record.key);
          if (!had || sent < had.sent) slips.set(record.key, { sent, record });
        }
      }
      set({
        show: slips.size > 0 ? member?.show !== false : (member?.show ?? false),
        loaded: true,
        slips: [...slips.values()]
          .map(({ record }) => record.data)
          // An account once chosen by mistake holds someone else's.
          .filter(({ personId }) => !member?.show || personId === member.id)
          .sort((a, b) => (a.month < b.month ? 1 : -1)),
      });
    } catch (cause) {
      if (!lifetime.signal.aborted)
        set({ ...snapshot, error: messageOf(cause) });
    }
  }
  return {
    snapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh() {
      reading ??= read().finally(() => {
        reading = undefined;
      });
      return reading;
    },
    close() {
      lifetime.abort();
      listeners.clear();
    },
  };
}
export type MySalaryStore = ReturnType<typeof createMySalaryStore>;
