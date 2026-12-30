import type { VerifiedEvent } from "nostr-tools";
import { expect, it } from "vitest";
import type { ReadFilter, RelayEvent } from "../../features/relay/events";
import {
  type PeopleRecord,
  type Person,
  type SlipData,
  type SlipRecord,
  TEMPLATE_V0,
} from "./records";
import {
  createMySalaryStore,
  createPeopleStore,
  readRecords,
  type SalaryHost,
  SENDS_PER_MINUTE,
  SETTLE_MS,
} from "./store";

const A = "a".repeat(64);
const B = "b".repeat(64);
const E = "e".repeat(64);
const E2 = "2".repeat(64);
const FOUNDERS = [A, B];

/** A relay and the host's sealing, with failures on request. */
function world() {
  let time = 1_800_000_000_000;
  let count = 0;
  const events: RelayEvent[] = [];
  const contents = new Map<string, PeopleRecord>();
  const fail: { when?: (to: string, record: PeopleRecord) => unknown } = {};
  /** The event is stored but the sender hears nothing. */
  const mute: { when?: (to: string, record: PeopleRecord) => boolean } = {};
  /** Events a minute from one person, in fixed windows, as the relay does. */
  const quota = {
    limit: Number.POSITIVE_INFINITY,
    refused: 0,
    used: new Map<string, number>(),
    count(who: string) {
      const window = Math.floor(time / 60_000);
      const key = `${who}:${window}`;
      const used = (this.used.get(key) ?? 0) + 1;
      if (used > this.limit) {
        this.refused++;
        const left = Math.ceil((window + 1) * 60 - time / 1000);
        throw Object.assign(new Error("Relay publication not confirmed"), {
          sent: false,
          reason: `rate-limited: quota exceeded; retry in ${left}s`,
        });
      }
      this.used.set(key, used);
    },
  };
  /** Runs whenever a store has waited for the relay's limit. */
  const waited: { call?: (() => Promise<void>) | undefined } = {};
  let approvals: SlipRecord[][] = [];
  const answer = { yes: true };
  let reads = 0;
  function founder(viewer: string) {
    const host: SalaryHost = {
      open: async (list) =>
        list.flatMap((event) => {
          const record = contents.get(event.id);
          return record ? [{ sent: event.created_at, record }] : [];
        }),
      seal: async (to, record) => {
        const id = String(++count).padStart(64, "0");
        contents.set(id, structuredClone(record));
        return {
          id,
          pubkey: viewer,
          created_at: Math.floor(time / 1000),
          kind: 1059,
          tags: [["p", to]],
          content: "",
          sig: "",
        } as unknown as VerifiedEvent;
      },
      approve: async (_purpose, records) => {
        approvals.push([...records]);
        return answer.yes;
      },
    };
    const session = {
      readRemote: async (filters: readonly ReadFilter[]) => {
        reads++;
        const [filter] = filters as [
          { "#p": string[]; authors: string[]; until?: number; limit: number },
        ];
        return events
          .filter(
            (event) =>
              event.tags[0]?.[1] === filter["#p"][0] &&
              filter.authors.includes(event.pubkey) &&
              event.created_at <= (filter.until ?? Number.POSITIVE_INFINITY),
          )
          .sort((x, y) => y.created_at - x.created_at || (x.id < y.id ? -1 : 1))
          .slice(0, filter.limit);
      },
      k2PublishEnvelope: async (event: VerifiedEvent) => {
        const to = event.tags[0]?.[1] ?? "";
        const record = contents.get(event.id) as PeopleRecord;
        const cause = fail.when?.(to, record);
        if (cause) throw cause;
        quota.count(viewer);
        events.push(event as unknown as RelayEvent);
        if (mute.when?.(to, record))
          throw Object.assign(new Error("Publication timed out"), {
            sent: true,
          });
        return event.id;
      },
    };
    return { session, host };
  }
  const clock = {
    now: () => time,
    uid: () => `u${String(++count).padStart(6, "0")}`,
    wait: async (ms: number) => {
      time += ms;
      await waited.call?.();
    },
  };
  return {
    events,
    contents,
    fail,
    quota,
    waited,
    mute,
    answer,
    clock,
    founder,
    reads: () => reads,
    approvals: () => approvals,
    clearApprovals: () => {
      approvals = [];
    },
    pass: (ms: number) => {
      time += ms;
    },
    people: (viewer: string, skew = 0) =>
      createPeopleStore({
        ...founder(viewer),
        viewer,
        founders: FOUNDERS,
        clock: { ...clock, now: () => time + skew },
      }),
    mine: (viewer: string) =>
      createMySalaryStore({ ...founder(viewer), viewer, founders: FOUNDERS }),
    slipsAt: (to: string) =>
      events
        .filter((event) => event.tags[0]?.[1] === to)
        .flatMap((event) => {
          const record = contents.get(event.id);
          return record?.type === "slip" ? [record] : [];
        }),
  };
}

const asha: Person = {
  id: "p1",
  pubkey: E,
  name: "Asha",
  role: "Engineer",
  start: "2026-04-01",
  tags: [{ tag: "Employee", from: "2026-04" }],
  pay: [{ from: "2026-04", amount: 1_200_000 }],
  state: "none",
  parent: "",
  pan: "",
  bank: "",
  uan: "",
};
const slip = (net = 90_000, month = "2026-12"): SlipData => ({
  personId: "p1",
  month,
  tag: "Employee",
  person: {
    name: "Asha",
    role: "",
    parent: "",
    pan: "",
    bank: "",
    uan: "",
    start: "2026-04-01",
  },
  employer: { name: "K", address: "B" },
  days: { total: 31, employed: 31, paid: 31 },
  leave: 0,
  earn: [{ name: "Basic", rate: 100_000, amount: 100_000 }],
  ded: [{ name: "TDS", amount: 100_000 - net }],
  gross: 100_000,
  deductions: 100_000 - net,
  net,
  tds: 100_000 - net,
  paidByEmployer: { pf: 0, esi: 0, gratuity: 0 },
  cost: 100_000,
  note: "",
  paidOn: `${month}-31`,
});
async function ready(w: ReturnType<typeof world>) {
  const a = w.people(A);
  await a.refresh();
  await a.savePerson(asha, 0);
  return a;
}

it("reads every record even when a pay run fills a page within one second", async () => {
  const w = world();
  const { host, session } = w.founder(A);
  for (let index = 0; index < 1_200; index++) {
    if (index % 400 === 0) w.pass(1000);
    await session.k2PublishEnvelope(
      await host.seal(A, {
        k2: "people",
        v: 1,
        type: "member",
        key: "k",
        uid: `x${index}`,
        rev: 1,
        at: 1,
        by: A,
        data: { show: true },
      }),
    );
  }
  const signal = new AbortController().signal;
  const all = await readRecords(session, host, A, FOUNDERS, signal);
  expect(new Set(all.map(({ record }) => record.uid)).size).toBe(1_200);
  // More in one second than a page holds can't be paged: an error, not a gap.
  for (let index = 0; index < 600; index++)
    await session.k2PublishEnvelope(
      await host.seal(A, {
        k2: "people",
        v: 1,
        type: "member",
        key: "k",
        uid: `y${index}`,
        rev: 1,
        at: 1,
        by: A,
        data: { show: true },
      }),
    );
  await expect(readRecords(session, host, A, FOUNDERS, signal)).rejects.toThrow(
    "Not every sealed record",
  );
});

it("shows My Salary to an employee before any slip, and the slip once paid", async () => {
  const w = world();
  const a = await ready(w);
  const mine = w.mine(E);
  await mine.refresh();
  expect(mine.snapshot()).toMatchObject({ show: true, slips: [] });
  expect(await a.pay(() => [slip()])).toBe(true);
  expect(a.snapshot().slips.get("p1:2026-12")?.state).toBe("sent");
  expect(a.snapshot().outstanding).toBe(0);
  await mine.refresh();
  expect(mine.snapshot().slips).toEqual([slip()]);
  const b = w.people(B);
  await b.refresh();
  expect(b.snapshot().slips.get("p1:2026-12")).toEqual({
    data: slip(),
    state: "sent",
  });
  // Nobody else was sent anything.
  const other = w.mine(E2);
  await other.refresh();
  expect(other.snapshot()).toMatchObject({ show: false, slips: [] });
});

it("sends a consultant nothing", async () => {
  const w = world();
  const a = w.people(A);
  await a.refresh();
  await a.savePerson(
    { ...asha, tags: [{ tag: "Consultant", from: "2026-04" }], pay: [] },
    0,
  );
  expect(w.events.some((event) => event.tags[0]?.[1] === E)).toBe(false);
});

it("pays nobody when the founder declines, or the page is out of date", async () => {
  const w = world();
  const a = await ready(w);
  w.answer.yes = false;
  expect(await a.pay(() => [slip()])).toBe(false);
  w.answer.yes = true;
  await expect(
    a.pay(() => {
      throw new Error("changed");
    }),
  ).rejects.toThrow("changed");
  expect(w.slipsAt(A)).toEqual([]);
  expect(a.snapshot().slips.size).toBe(0);
});

it("never pays a month twice", async () => {
  const w = world();
  const a = await ready(w);
  await a.pay(() => [slip()]);
  await expect(a.pay(() => [slip(80_000)])).rejects.toThrow("already paid");
  const b = w.people(B);
  await expect(b.pay(() => [slip(80_000)])).rejects.toThrow("already paid");
});

it("keeps a slip the relay stored without saying so, as the same record", async () => {
  const w = world();
  const a = await ready(w);
  w.mute.when = (to, record) => to === A && record.type === "slip";
  await expect(a.pay(() => [slip()])).rejects.toThrow(
    "Not confirmed yet: Asha",
  );
  expect(a.snapshot().slips.get("p1:2026-12")?.state).toBe("checking");
  w.mute.when = undefined as never;
  await a.refresh();
  expect(a.snapshot().slips.get("p1:2026-12")?.state).toBe("sent");
  expect(new Set(w.slipsAt(A).map(({ uid }) => uid)).size).toBe(1);
  expect(w.slipsAt(E)).toHaveLength(1);
});

it("leaves a refused salary unpaid and pays the rest", async () => {
  const w = world();
  const a = await ready(w);
  await a.savePerson({ ...asha, id: "p2", pubkey: E2, name: "Dev" }, 0);
  w.fail.when = (_to, record) =>
    record.type === "slip" && record.key.startsWith("p1")
      ? Object.assign(new Error("Refused"), { sent: false })
      : undefined;
  const dev = { ...slip(), personId: "p2" };
  await expect(a.pay(() => [slip(), dev])).rejects.toThrow("Not paid: Asha");
  expect([...a.snapshot().slips.keys()]).toEqual(["p2:2026-12"]);
  expect(a.snapshot().slips.get("p2:2026-12")?.state).toBe("sent");
  w.fail.when = undefined as never;
  expect(await a.pay(() => [slip()])).toBe(true);
});

it("sends an undelivered slip later, once", async () => {
  const w = world();
  const a = await ready(w);
  w.fail.when = (to, record) =>
    to === E && record.type === "slip"
      ? Object.assign(new Error("Offline"), { sent: false })
      : undefined;
  expect(await a.pay(() => [slip()])).toBe(true);
  expect(a.snapshot()).toMatchObject({ outstanding: 1, sendError: "Offline" });
  expect(a.snapshot().slips.get("p1:2026-12")?.state).toBe("sending");
  w.fail.when = undefined as never;
  // A's app never comes back; B's sends it, after giving A time.
  const b = w.people(B);
  await b.refresh();
  expect(w.slipsAt(E)).toHaveLength(0);
  w.pass(SETTLE_MS);
  await b.refresh();
  expect(w.slipsAt(E)).toHaveLength(1);
  await a.refresh();
  expect(w.slipsAt(E)).toHaveLength(1);
  expect(a.snapshot().outstanding).toBe(0);
});

it("sends one slip when two founders pay at once, whichever clock is slow", async () => {
  for (const skew of [0, -3 * 60_000, 3 * 60_000]) {
    const w = world();
    await ready(w);
    const a = w.people(A);
    const b = w.people(B, skew);
    // Both pass the "already paid" check before either has written.
    let release: () => void = () => {};
    const both = new Promise<void>((resolve) => {
      release = resolve;
    });
    let waiting = 0;
    for (const store of [a, b]) await store.refresh();
    const approveTogether = async (yes: boolean) => {
      if (++waiting === 2) release();
      await both;
      return yes;
    };
    const pa = createWithApproval(w, A, 0, approveTogether);
    const pb = createWithApproval(w, B, skew, approveTogether);
    await Promise.allSettled([
      pa.pay(() => [slip(90_000)]),
      pb.pay(() => [slip(80_000)]),
    ]);
    w.pass(SETTLE_MS * 2);
    await pa.refresh();
    await pb.refresh();
    await pa.refresh();
    const reached = new Set(w.slipsAt(E).map(({ uid }) => uid));
    expect(reached.size).toBe(1);
    const mine = w.mine(E);
    await mine.refresh();
    const shown = mine.snapshot().slips[0];
    expect(pa.snapshot().slips.get("p1:2026-12")).toEqual({
      data: shown,
      state: "sent",
    });
    expect(pb.snapshot().slips.get("p1:2026-12")?.data).toEqual(shown);
    expect(pa.snapshot().doubled.has("p1:2026-12")).toBe(true);
  }
});
function createWithApproval(
  w: ReturnType<typeof world>,
  viewer: string,
  skew: number,
  approve: (yes: boolean) => Promise<boolean>,
) {
  const { host, session } = w.founder(viewer);
  return createPeopleStore({
    session,
    host: { ...host, approve: () => approve(true) },
    viewer,
    founders: FOUNDERS,
    clock: { ...w.clock, now: () => w.clock.now() + skew },
  });
}

it("refuses to save over someone else's change", async () => {
  const w = world();
  const a = await ready(w);
  const b = w.people(B);
  await b.refresh();
  await b.savePerson({ ...asha, role: "Lead" }, b.personRev("p1"));
  await expect(
    a.savePerson({ ...asha, role: "Junior" }, a.personRev("p1")),
  ).rejects.toThrow("Someone else saved this");
  expect(a.snapshot().people[0]?.role).toBe("Lead");
});

it("sends every slip to a new account and hides the page on the old one", async () => {
  const w = world();
  const a = await ready(w);
  await a.pay(() => [slip(), slip(90_000, "2026-10")]);
  await a.savePerson({ ...asha, pubkey: E2 }, a.personRev("p1"));
  expect(w.slipsAt(E2)).toHaveLength(2);
  const [old, next] = [w.mine(E), w.mine(E2)];
  await old.refresh();
  await next.refresh();
  expect(old.snapshot().show).toBe(false);
  expect(next.snapshot()).toMatchObject({ show: true });
  expect(next.snapshot().slips.map(({ month }) => month)).toEqual([
    "2026-12",
    "2026-10",
  ]);
});

it("won't remove someone who has a slip", async () => {
  const w = world();
  const a = await ready(w);
  await a.pay(() => [slip()]);
  await expect(
    a.savePerson({ ...asha, removed: true }, a.personRev("p1")),
  ).rejects.toThrow("can't be removed");
});

it("blocks a month whose slip the relay lost, until the backup is restored", async () => {
  const w = world();
  const a = await ready(w);
  await a.saveTemplate(TEMPLATE_V0, 0);
  await a.pay(() => [slip()]);
  const file = JSON.parse(JSON.stringify(a.backup()));
  // The relay drops every slip.
  for (let at = w.events.length - 1; at >= 0; at--) {
    const event = w.events[at];
    if (event && w.contents.get(event.id)?.type === "slip")
      w.events.splice(at, 1);
  }
  const again = w.people(A);
  await again.refresh();
  expect(again.snapshot().lost.has("p1:2026-12")).toBe(true);
  await expect(again.pay(() => [slip(80_000)])).rejects.toThrow("already paid");
  expect(again.planRestore(file)).toMatchObject({ differ: 0 });
  expect(await again.restore(file)).toBe(true);
  expect(again.snapshot().slips.get("p1:2026-12")).toEqual({
    data: slip(),
    state: "sent",
  });
  for (const to of [A, B, E]) expect(w.slipsAt(to)).toHaveLength(1);
  // Restoring again sends nothing.
  expect(again.planRestore(file).records).toEqual([]);
  expect(() => again.planRestore({})).toThrow("not a People backup");
});

it("never lets a backup replace a paid slip", async () => {
  const w = world();
  const a = await ready(w);
  await a.pay(() => [slip()]);
  const file = JSON.parse(JSON.stringify(a.backup()));
  for (const record of file.records)
    if (record.type === "slip") {
      record.uid = "older";
      record.at = 1;
      record.data = slip(70_000);
    }
  expect(a.planRestore(file)).toEqual({ records: [], differ: 1 });
});

it("never loses a paid slip to a relay copy that lags behind", async () => {
  const w = world();
  const { host, session } = w.founder(A);
  let stale: readonly RelayEvent[] | undefined;
  const read = session.readRemote;
  const store = createPeopleStore({
    session: {
      ...session,
      readRemote: async (filters) => {
        const [filter] = filters;
        expect(filter?.consistency).toBe("strong");
        const now = await read(filters);
        return stale
          ? now.filter((event) => stale?.some(({ id }) => id === event.id))
          : now;
      },
    },
    host,
    viewer: A,
    founders: FOUNDERS,
    clock: w.clock,
  });
  await store.refresh();
  await store.savePerson(asha, 0);
  stale = [...w.events];
  expect(await store.pay(() => [slip()])).toBe(true);
  await store.refresh();
  await expect(store.pay(() => [slip(80_000)])).rejects.toThrow("already paid");
  expect(new Set(w.slipsAt(A).map(({ uid }) => uid)).size).toBe(1);
});

it("treats a relay error as unsure, never as unpaid", async () => {
  const w = world();
  const a = await ready(w);
  w.mute.when = (to, record) => to === A && record.type === "slip";
  await a.pay(() => [slip()]).catch(() => {});
  expect(a.snapshot().slips.get("p1:2026-12")?.state).toBe("checking");
  await expect(a.pay(() => [slip(80_000)])).rejects.toThrow("already paid");
});

it("tells the founder whose slip lost, and shows both amounts", async () => {
  const w = world();
  await ready(w);
  const b = w.people(B);
  await b.refresh();
  // B pays while A's question is open: A is stopped before writing.
  const slow = createWithApproval(w, A, 0, async (yes) => {
    await b.pay(() => [slip(80_000)]);
    return yes;
  });
  await expect(slow.pay(() => [slip(90_000)])).rejects.toThrow("already paid");
  expect(w.slipsAt(E).map(({ data }) => data.net)).toEqual([80_000]);
});

it("keeps showing that a month was paid twice", async () => {
  const w = world();
  const a = await ready(w);
  await a.pay(() => [slip(90_000)]);
  // B's app, cut off from A's slip, wrote its own copy anyway.
  const { host, session } = w.founder(B);
  const [mine] = w.slipsAt(A);
  if (!mine) throw new Error("no slip");
  await session.k2PublishEnvelope(
    await host.seal(A, { ...mine, uid: "other", by: B, data: slip(80_000) }),
  );
  await a.refresh();
  expect(a.snapshot().doubled.get("p1:2026-12")).toEqual([90_000, 80_000]);
  expect(a.snapshot().slips.get("p1:2026-12")?.data.net).toBe(90_000);
  expect(w.slipsAt(E).map(({ data }) => data.net)).toEqual([90_000]);
});

it("finishes a restore that was interrupted", async () => {
  const w = world();
  const a = await ready(w);
  await a.pay(() => [slip(90_000, "2026-11")]);
  await a.pay(() => [slip()]);
  const file = JSON.parse(JSON.stringify(a.backup()));
  for (let at = w.events.length - 1; at >= 0; at--) {
    const event = w.events[at];
    if (event && w.contents.get(event.id)?.type === "slip")
      w.events.splice(at, 1);
  }
  w.pass(1000);
  const first = w.people(A);
  w.fail.when = (_to, record) =>
    record.type === "slip" && record.key.endsWith("2026-12")
      ? Object.assign(new Error("Offline"), { sent: false })
      : undefined;
  await expect(first.restore(file)).rejects.toThrow("1 of 2");
  w.fail.when = undefined as never;
  w.pass(1000);
  // The app was closed in between.
  const again = w.people(A);
  await again.refresh();
  expect(await again.restore(file)).toBe(true);
  expect(again.snapshot().outstanding).toBe(0);
  for (const to of [A, B, E])
    expect(new Set(w.slipsAt(to).map(({ key }) => key)).size).toBe(2);
});

it("sends everyone else's slip when one can't be sealed", async () => {
  const w = world();
  const { host, session } = w.founder(A);
  let broken = true;
  const a = createPeopleStore({
    session,
    host: {
      ...host,
      seal: (to, record) =>
        broken && record.type === "slip" && record.key.startsWith("p1")
          ? Promise.reject("Unlock your keychain")
          : host.seal(to, record),
    },
    viewer: A,
    founders: FOUNDERS,
    clock: w.clock,
  });
  await a.refresh();
  await a.savePerson(asha, 0);
  await a.savePerson({ ...asha, id: "p2", pubkey: E2, name: "Dev" }, 0);
  const dev = { ...slip(), personId: "p2" };
  await expect(a.pay(() => [slip(), dev])).rejects.toThrow(
    "Not paid: Asha. Unlock your keychain",
  );
  expect(w.slipsAt(E2)).toHaveLength(1);
  // Never sealed, so never sent: Asha is simply unpaid.
  expect(a.snapshot().slips.has("p1:2026-12")).toBe(false);
  broken = false;
  expect(await a.pay(() => [slip()])).toBe(true);
});

it("shows an account only the slips of the person it belongs to now", async () => {
  const w = world();
  const a = await ready(w);
  await a.pay(() => [slip()]);
  // Asha was on the wrong account; then its owner is added.
  await a.savePerson({ ...asha, pubkey: E2 }, a.personRev("p1"));
  w.pass(1000);
  await a.savePerson({ ...asha, id: "p9", name: "Ravi" }, 0);
  await a.pay(() => [{ ...slip(50_000), personId: "p9" }]);
  const ravi = w.mine(E);
  await ravi.refresh();
  expect(ravi.snapshot().show).toBe(true);
  expect(ravi.snapshot().slips.map(({ net }) => net)).toEqual([50_000]);
});

it("tells one of two founders who save the same person at once", async () => {
  const w = world();
  const a = await ready(w);
  const b = w.people(B);
  await b.refresh();
  const results = await Promise.allSettled([
    a.savePerson({ ...asha, role: "Lead" }, a.personRev("p1")),
    b.savePerson({ ...asha, role: "Junior" }, b.personRev("p1")),
  ]);
  await a.refresh();
  await b.refresh();
  expect(a.snapshot().people).toEqual(b.snapshot().people);
  const kept = a.snapshot().people[0]?.role;
  const [ra, rb] = results;
  const told = (
    result: PromiseSettledResult<unknown> | undefined,
    store: typeof a,
  ) => result?.status === "rejected" || store.snapshot().replaced.length > 0;
  expect(kept === "Lead" ? told(rb, b) : told(ra, a)).toBe(true);
  expect(kept === "Lead" ? told(ra, a) : told(rb, b)).toBe(false);
});

it("keeps someone who was paid while being removed", async () => {
  const w = world();
  const a = await ready(w);
  const { host, session } = w.founder(B);
  await a.pay(() => [slip()]);
  await session.k2PublishEnvelope(
    await host.seal(A, {
      k2: "people",
      v: 1,
      type: "person",
      key: "p1",
      uid: "gone",
      rev: 2,
      at: w.clock.now(),
      by: B,
      data: { ...asha, removed: true },
    }),
  );
  w.pass(SETTLE_MS);
  await a.refresh();
  expect(a.snapshot().people.map(({ id }) => id)).toEqual(["p1"]);
  expect(a.snapshot().outstanding).toBe(0);
});

it("works with one founder", async () => {
  const w = world();
  const a = createPeopleStore({
    ...w.founder(A),
    viewer: A,
    founders: [A],
    clock: w.clock,
  });
  await a.refresh();
  await a.savePerson(asha, 0);
  expect(await a.pay(() => [slip()])).toBe(true);
  expect(a.snapshot()).toMatchObject({ outstanding: 0 });
  expect(w.slipsAt(E)).toHaveLength(1);
  // A second founder added later receives everything that came before.
  w.pass(1000);
  const later = w.people(A);
  await later.refresh();
  const b = w.people(B);
  await b.refresh();
  expect(b.snapshot().people).toHaveLength(1);
  expect(b.snapshot().slips.get("p1:2026-12")?.data).toEqual(slip());
  // Who was sent what before is not known to the newcomer, whose app then
  // sends the same record once more: the employee still has one slip.
  w.pass(SETTLE_MS);
  await b.refresh();
  expect(b.snapshot().outstanding).toBe(0);
  const mine = w.mine(E);
  await mine.refresh();
  expect(mine.snapshot().slips).toEqual([slip()]);
});

it("keeps an unsure save on the page and never sends on it", async () => {
  const w = world();
  const a = await ready(w);
  await a.pay(() => [slip()]);
  w.fail.when = (_to, record) =>
    record.type === "person"
      ? Object.assign(new Error("Publication timed out"), { sent: true })
      : undefined;
  expect(
    await a.savePerson({ ...asha, id: "p2", pubkey: E2, name: "Dev" }, 0),
  ).toBe(false);
  expect(a.snapshot().people.map(({ name }) => name)).toEqual(["Asha", "Dev"]);
  expect(a.snapshot().outstanding).toBeGreaterThan(0);
  await expect(
    a.savePerson({ ...asha, id: "p3", pubkey: E2, name: "Dev" }, 0),
  ).rejects.toThrow("already has this Buzz account");
  await expect(
    a.savePerson({ ...asha, id: "p2", pubkey: E2, name: "Dev" }, 0),
  ).rejects.toThrow("You already saved");
  await a.refresh();
  // Nothing at all went to an account on the strength of that save.
  expect(w.events.some((event) => event.tags[0]?.[1] === E2)).toBe(false);
  w.fail.when = undefined as never;
  await a.refresh();
  expect(a.snapshot().outstanding).toBe(0);
});

it("delivers to everyone else past people who can't be reached, without piling up receipts", async () => {
  const w = world();
  const a = await ready(w);
  const keys = ["3", "4", "5"].map((digit) => digit.repeat(64));
  for (const [index, pubkey] of keys.entries())
    await a.savePerson(
      { ...asha, id: `q${index}`, name: `Q${index}`, pubkey },
      0,
    );
  const refusing = [E, keys[0], keys[1]];
  w.fail.when = (to, record) =>
    record.type === "slip" && refusing.includes(to)
      ? Object.assign(new Error("Refused"), { sent: false })
      : undefined;
  await a.pay(() => [
    slip(),
    ...keys.map((_, index) => ({ ...slip(), personId: `q${index}` })),
  ]);
  await a.refresh();
  expect(w.slipsAt(keys[2] ?? "")).toHaveLength(1);
  const receipts = () =>
    [...w.contents.values()].filter(({ type }) => type === "receipts").length;
  const before = receipts();
  for (let round = 0; round < 10; round++) await a.refresh();
  expect(receipts()).toBe(before);
  expect(a.snapshot().outstanding).toBe(3);
});

it("orders its notes even when the clock is put back", async () => {
  const w = world();
  const a = await ready(w);
  await a.pay(() => [slip()]);
  const file = JSON.parse(JSON.stringify(a.backup()));
  for (let at = w.events.length - 1; at >= 0; at--) {
    const event = w.events[at];
    if (event && w.contents.get(event.id)?.type === "slip")
      w.events.splice(at, 1);
  }
  w.pass(-86_400_000);
  const later = w.people(A);
  await later.refresh();
  expect(await later.restore(file)).toBe(true);
  expect(w.slipsAt(E)).toHaveLength(1);
  await later.savePerson({ ...asha, pubkey: E2 }, later.personRev("p1"));
  const count = w.events.length;
  for (let round = 0; round < 3; round++) {
    const again = w.people(A);
    await again.refresh();
    expect(again.snapshot().outstanding).toBe(0);
  }
  expect(w.events.length).toBe(count);
  const old = w.mine(E);
  await old.refresh();
  expect(old.snapshot().show).toBe(false);
});

it("restores nobody's slip until the person it belongs to is back", async () => {
  const w = world();
  const a = await ready(w);
  await a.pay(() => [slip()]);
  await a.savePerson({ ...asha, pubkey: E2 }, a.personRev("p1"));
  const file = JSON.parse(JSON.stringify(a.backup()));
  for (let at = w.events.length - 1; at >= 0; at--) {
    const event = w.events[at];
    const record = event && w.contents.get(event.id);
    if (
      record?.type === "slip" ||
      (record?.type === "person" && record.rev > 1)
    )
      w.events.splice(at, 1);
  }
  const again = w.people(A);
  await again.refresh();
  w.fail.when = (_to, record) =>
    record.type === "person"
      ? Object.assign(new Error("Refused"), { sent: false })
      : undefined;
  await expect(again.restore(file)).rejects.toThrow("2 of 2");
  expect(w.slipsAt(E)).toHaveLength(0);
  w.fail.when = undefined as never;
  expect(await again.restore(file)).toBe(true);
  expect(w.slipsAt(E)).toHaveLength(0);
  expect(w.slipsAt(E2)).toHaveLength(1);
});

it("never shows a new founder someone without what they were already paid", async () => {
  const w = world();
  const alone = createPeopleStore({
    ...w.founder(A),
    viewer: A,
    founders: [A],
    clock: w.clock,
  });
  await alone.refresh();
  await alone.savePerson(asha, 0);
  await alone.pay(() => [slip()]);
  let left = 1;
  w.fail.when = (to) =>
    to === B && left-- <= 0
      ? Object.assign(new Error("Offline"), { sent: false })
      : undefined;
  const a = w.people(A);
  await a.refresh();
  w.fail.when = undefined as never;
  const b = w.people(B);
  await expect(b.pay(() => [slip(80_000)])).rejects.toThrow("already paid");
});

const crowd = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    ...asha,
    id: `c${index}`,
    name: `C${index}`,
    pubkey: index.toString(16).padStart(64, "9"),
  }));

it.each([60, 25])(
  "restores years of slips within a relay limit of %i a minute, each sent once",
  async (limit) => {
    const w = world();
    const people = crowd(8);
    const months = Array.from(
      { length: 12 },
      (_, index) => `2026-${String(index + 1).padStart(2, "0")}`,
    );
    const alone = () =>
      createPeopleStore({
        ...w.founder(A),
        viewer: A,
        founders: [A],
        clock: w.clock,
      });
    const a = alone();
    await a.refresh();
    for (const person of people) await a.savePerson(person, 0);
    for (const month of months)
      await a.pay(() =>
        people.map(({ id }) => ({ ...slip(90_000, month), personId: id })),
      );
    const file = JSON.parse(JSON.stringify(a.backup()));
    w.events.length = 0;
    w.pass(60_000);
    w.quota.limit = limit;
    const again = alone();
    await again.refresh();
    expect(await again.restore(file)).toBe(true);
    expect(again.snapshot()).toMatchObject({ outstanding: 0, waiting: false });
    for (const { pubkey } of people) expect(w.slipsAt(pubkey)).toHaveLength(12);
    if (limit > SENDS_PER_MINUTE) expect(w.quota.refused).toBe(0);
    const count = w.events.length;
    const later = alone();
    await later.refresh();
    expect(w.events).toHaveLength(count);
  },
);

it("pays a hundred people at once within the relay's limit", async () => {
  const w = world();
  const people = crowd(100);
  const a = w.people(A);
  await a.refresh();
  for (const person of people) await a.savePerson(person, 0);
  w.quota.limit = 60;
  expect(
    await a.pay(() => people.map(({ id }) => ({ ...slip(), personId: id }))),
  ).toBe(true);
  expect(a.snapshot().outstanding).toBe(0);
  expect(w.quota.refused).toBe(0);
});

it("doesn't send again what it could not note", async () => {
  const w = world();
  const a = await ready(w);
  w.fail.when = (_to, record) =>
    record.type === "receipts" &&
    record.data.items.some(({ state }) => state === "sent")
      ? Object.assign(new Error("Offline"), { sent: false })
      : undefined;
  await a.pay(() => [slip()]);
  await a.refresh();
  await a.refresh();
  expect(w.slipsAt(E)).toHaveLength(1);
  w.fail.when = undefined as never;
  await a.refresh();
  const later = w.people(A);
  await later.refresh();
  expect(later.snapshot().slips.get("p1:2026-12")?.state).toBe("sent");
  expect(w.slipsAt(E)).toHaveLength(1);
});

it("follows an account changed on another computer during a long delivery", async () => {
  const w = world();
  const people = crowd(100);
  const a = w.people(A);
  await a.refresh();
  for (const person of people) await a.savePerson(person, 0);
  const last = people[99] as Person;
  // The same founder on a second computer, once the slips are going out.
  w.waited.call = async () => {
    if (!w.slipsAt(people[20]?.pubkey ?? "").length) return;
    w.waited.call = undefined;
    const { session, host } = w.founder(A);
    for (const to of FOUNDERS)
      await session.k2PublishEnvelope(
        await host.seal(to, {
          k2: "people",
          v: 1,
          type: "person",
          key: last.id,
          uid: "moved",
          rev: 2,
          at: w.clock.now(),
          by: A,
          data: { ...last, pubkey: E2 },
        }),
      );
  };
  await a.pay(() => people.map(({ id }) => ({ ...slip(), personId: id })));
  expect(w.waited.call).toBeUndefined();
  expect(w.slipsAt(last.pubkey)).toHaveLength(0);
  expect(w.slipsAt(E2)).toHaveLength(1);
});

it("stops early when offline and names everyone left unpaid", async () => {
  const w = world();
  const people = crowd(20);
  const a = w.people(A);
  await a.refresh();
  for (const person of people) await a.savePerson(person, 0);
  let sends = 0;
  let left = 5;
  w.fail.when = (_to, record) => {
    if (record.type !== "slip" || left-- > 0) return undefined;
    sends++;
    return Object.assign(new Error("Publication timed out"), { sent: false });
  };
  const all = () => people.map(({ id }) => ({ ...slip(), personId: id }));
  await expect(a.pay(all)).rejects.toThrow(/^Not paid: Asha/);
  expect(a.snapshot().slips.size).toBe(5);
  expect(sends).toBeLessThan(10);
  w.fail.when = undefined as never;
  expect(await a.pay(() => all().slice(5))).toBe(true);
  expect(a.snapshot().slips.size).toBe(20);
});
