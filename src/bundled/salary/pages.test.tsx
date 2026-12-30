// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MySalaryPage } from "./MySalaryPage";
import { PayTab } from "./PayTab";
import type { Entries } from "./pay";
import { NumberInput } from "./parts";
import { draftSlip } from "./payroll";
import { type Person, type SlipData, slipKey, TEMPLATE_V0 } from "./records";
import type { MySalaryStore, PeopleSnapshot, PeopleStore } from "./store";
import { useState } from "react";
import { TemplateTab } from "./TemplateTab";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const person: Person = {
  id: "p1",
  pubkey: "e".repeat(64),
  name: "Asha Rao",
  role: "",
  start: "2026-04-01",
  tags: [{ tag: "Employee", from: "2026-04" }],
  pay: [{ from: "2026-04", amount: 1_800_000 }],
  state: "karnataka",
  parent: "",
  pan: "",
  bank: "",
  uan: "",
};
const template = { ...TEMPLATE_V0, employer: { name: "K", address: "B" } };
function made(month: string): SlipData {
  const draft = draftSlip(person, template, month, { tds: 12_567 }, undefined);
  if (!draft.ok) throw new Error(draft.reason);
  return { ...draft.slip, paidOn: `${month}-28` };
}
const snapshot = (slips: SlipData[] = []): PeopleSnapshot => ({
  status: "ready",
  busy: false,
  waiting: false,
  unconfirmed: [],
  outstanding: 0,
  people: [person],
  template,
  slips: new Map(
    slips.map((data) => [
      slipKey(data.personId, data.month),
      { data, state: "sent" as const },
    ]),
  ),
  lost: new Set(),
  doubled: new Map(),
  replaced: [],
});

function Pay({ store, now }: { store: PeopleStore; now: PeopleSnapshot }) {
  const [entries, setEntries] = useState<Entries>({});
  return (
    <PayTab
      store={store}
      snapshot={now}
      entries={entries}
      onEntries={(change) => setEntries(change)}
      months={["2026-11", "2026-12"]}
    />
  );
}

it("asks for the first TDS, then pays exactly what it shows", async () => {
  vi.setSystemTime(new Date("2026-12-31T12:00:00"));
  const paid: (readonly SlipData[])[] = [];
  const now = snapshot();
  const store = {
    pay: vi.fn(async (check: (now: PeopleSnapshot) => readonly SlipData[]) => {
      paid.push(check(now));
      return true;
    }),
  } as unknown as PeopleStore;
  render(<Pay store={store} now={now} />);
  expect(screen.getByText(/Enter TDS/)).toBeInTheDocument();
  const pay = screen.getByRole("button", { name: "Mark 1 salary as paid…" });
  fireEvent.click(pay);
  expect(await screen.findByRole("alert")).toHaveTextContent("Asha Rao");
  expect(store.pay).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("TDS for Asha Rao"), {
    target: { value: "12567" },
  });
  expect(screen.getAllByText("₹1,37,233").length).toBeGreaterThan(0);
  fireEvent.click(pay);
  await screen.findByText("1 salary for December 2026 marked as paid.");
  expect(paid).toEqual([[{ ...made("2026-12"), paidOn: "2026-12-31" }]]);
  // Unticked, nobody is left.
  fireEvent.click(screen.getByRole("checkbox", { name: "Asha Rao" }));
  expect(
    screen.getByRole("button", { name: "Nothing left to mark" }),
  ).toBeDisabled();
});

it("locks a paid salary", () => {
  vi.setSystemTime(new Date("2026-12-31T12:00:00"));
  render(<Pay store={{} as PeopleStore} now={snapshot([made("2026-12")])} />);
  const box = screen.getByRole("checkbox", { name: "Asha Rao" });
  expect(box).toBeChecked();
  expect(box).toHaveAttribute("aria-disabled", "true");
  expect(screen.queryByRole("button", { name: /Adjust/ })).toBeNull();
  expect(screen.getByText("Paid")).toBeInTheDocument();
});

it("shows an employee the slip and a statement, and follows a new one", async () => {
  let current = {
    show: true,
    loaded: true,
    slips: [made("2026-12"), made("2026-11")] as SlipData[],
  };
  const listeners = new Set<() => void>();
  const store = {
    snapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh: vi.fn(async () => {}),
  } as unknown as MySalaryStore;
  render(<MySalaryPage store={store} />);
  const slip = screen.getByRole("region", {
    name: "Salary slip, December 2026",
  });
  expect(within(slip).getByText("₹1,37,233")).toBeInTheDocument();
  expect(
    within(slip).getByText(/one lakh thirty-seven thousand/),
  ).toBeInTheDocument();
  const statement = screen.getByRole("region", { name: "Salary statement" });
  expect(within(statement).getByText("₹2,74,466")).toBeInTheDocument();
  expect(within(statement).queryByText("Cost to firm")).toBeNull();
  current = { ...current, slips: [made("2027-01"), ...current.slips] };
  for (const listener of listeners) listener();
  await screen.findByRole("region", { name: "Salary slip, January 2027" });
});

it("shows what the template does and warns under the 50% rule", async () => {
  const store = {
    templateRev: () => 1,
    saveTemplate: vi.fn(async () => {}),
  } as unknown as PeopleStore;
  render(<TemplateTab store={store} snapshot={snapshot()} />);
  expect(screen.getByText(/at least half of total pay/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Basic, % of monthly CTC"), {
    target: { value: "35" },
  });
  expect(screen.getByText(/Basic is under half/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Save template" }));
  await waitFor(() =>
    expect(store.saveTemplate).toHaveBeenCalledWith(
      { ...template, basicPercent: 35 },
      1,
    ),
  );
});

it("keeps a mistyped amount on screen instead of reading another number", () => {
  const seen: (number | undefined)[] = [];
  function Box() {
    const [value, setValue] = useState<number>();
    return (
      <NumberInput
        aria-label="Amount"
        value={value}
        onChange={(next) => {
          seen.push(next);
          setValue(next);
        }}
      />
    );
  }
  render(<Box />);
  const box = screen.getByLabelText("Amount");
  for (const typed of ["1200000", "1200000.", "1200000.5", "1200000.50"]) {
    fireEvent.change(box, { target: { value: typed } });
    expect(box).toHaveValue(typed);
  }
  expect(seen).toEqual([1_200_000, Number.NaN, Number.NaN, Number.NaN]);
  fireEvent.change(box, { target: { value: "12,00,000" } });
  expect(seen.at(-1)).toBe(1_200_000);
});
