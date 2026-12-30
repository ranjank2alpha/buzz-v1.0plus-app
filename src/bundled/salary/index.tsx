import { invoke, isTauri } from "@tauri-apps/api/core";
import type { VerifiedEvent } from "nostr-tools";
import type { PluginModule } from "../../plugins/api";
import { MySalaryPage } from "./MySalaryPage";
import { PeoplePage } from "./PeoplePage";
import type { Entries } from "./pay";
import {
  createMySalaryStore,
  createPeopleStore,
  type Opened,
  type SalaryHost,
} from "./store";

const RETRY_MS = 5 * 60_000;
const FIRST_MS = 30_000;
const CHECK_MS = 15 * 60_000;

const host: SalaryHost = {
  open: (events) => invoke<Opened[]>("k2_people_open", { events }),
  seal: (to, record) => invoke<VerifiedEvent>("k2_people_seal", { to, record }),
  approve: (purpose, records) =>
    invoke<boolean>("k2_people_approve", { purpose, records }),
};

// Fork (k2alpha, 1.0.23-1): payroll for the founders named at build time, and
// each employee's own slips (design section 13). Nobody else gets a page.
export const inject = ["pages", "relay"];
export const apply: PluginModule["apply"] = async (ctx) => {
  if (!isTauri()) return;
  const founders = await invoke<string[]>("k2_people_founders").catch(
    (): string[] => [],
  );
  if (!founders.length) return;
  const relay = ctx.relay;
  // Outlives a reconnection as well as the page.
  const entries: { current: Entries } = { current: {} };
  ctx.effect(() => {
    let bound: unknown;
    let stop: (() => void) | undefined;

    function bind() {
      const connection = relay.snapshot();
      const session =
        connection.status === "ready" && connection.viewer
          ? connection.session
          : undefined;
      if (session === bound) return;
      stop?.();
      stop = undefined;
      bound = session;
      if (!session || !connection.viewer) return;
      stop = founders.includes(connection.viewer)
        ? runPayroll(session, connection.viewer)
        : runMySalary(session, connection.viewer);
    }
    type Session = NonNullable<ReturnType<typeof relay.snapshot>["session"]>;

    function runPayroll(session: Session, viewer: string) {
      const store = createPeopleStore({ session, host, viewer, founders });
      const remove = ctx.pages.register({
        id: "people",
        title: "People",
        layout: "document",
        primary: true,
        component: () => (
          <PeoplePage store={store} session={session} entries={entries} />
        ),
      });
      const refresh = () => void store.refresh().catch(() => {});
      const connected = () => session.live.snapshot().status === "connected";
      // Sends go out on the live socket, so the first pass waits for it.
      let started = false;
      const start = () => {
        if (started || !connected()) return;
        started = true;
        refresh();
      };
      const unlive = session.live.subscribe(start);
      start();
      const timer = setInterval(() => {
        const { busy, outstanding, status } = store.snapshot();
        if (connected() && !busy && (outstanding > 0 || status === "error"))
          refresh();
      }, RETRY_MS);
      return () => {
        clearInterval(timer);
        unlive();
        remove();
        store.close();
      };
    }

    function runMySalary(session: Session, viewer: string) {
      const store = createMySalaryStore({ session, host, viewer, founders });
      let remove: (() => void) | undefined;
      const show = () => {
        const wanted = store.snapshot().show;
        if (wanted && !remove)
          remove = ctx.pages.register({
            id: "my-salary",
            title: "My Salary",
            layout: "document",
            primary: true,
            component: () => <MySalaryPage store={store} />,
          });
        else if (!wanted && remove) {
          remove();
          remove = undefined;
        }
      };
      const unshow = store.subscribe(show);
      let soon: ReturnType<typeof setTimeout> | undefined;
      const first = () =>
        void store.refresh().then(() => {
          // Until one read works, nobody knows whether to show the page.
          if (!store.snapshot().loaded) soon = setTimeout(first, FIRST_MS);
        });
      first();
      const timer = setInterval(() => void store.refresh(), CHECK_MS);
      return () => {
        clearInterval(timer);
        clearTimeout(soon);
        unshow();
        remove?.();
        store.close();
      };
    }

    const unsubscribe = relay.subscribe(bind);
    bind();
    return () => {
      unsubscribe();
      stop?.();
    };
  });
};
