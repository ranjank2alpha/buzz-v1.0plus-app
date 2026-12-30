/** Fork (My Salary, design section 13): the records founders seal, and how
 * one is chosen when several say something about the same thing. */
import type { PtState } from "./payroll";

export type Tag = "Employee" | "Intern" | "Consultant";

export type Person = Readonly<{
  id: string;
  /** Their Buzz account. */
  pubkey: string;
  name: string;
  role: string;
  start: string;
  exit?: string | undefined;
  tags: readonly Readonly<{ tag: Tag; from: string }>[];
  /** Annual CTC for an Employee, monthly stipend for an Intern. */
  pay: readonly Readonly<{ from: string; amount: number }>[];
  state: PtState;
  /** Monthly professional tax when `state` is `other`. */
  stateAmount?: number | undefined;
  parent: string;
  pan: string;
  bank: string;
  uan: string;
  removed?: boolean | undefined;
}>;

export type Employer = Readonly<{ name: string; address: string }>;
export type Template = Readonly<{
  employer: Employer;
  basicPercent: number;
  hraPercent: number;
  allowances: readonly Readonly<{ name: string; amount: number }>[];
  pf: "off" | "ceiling" | "actual";
  esi: boolean;
  gratuity: boolean;
}>;
export const TEMPLATE_V0: Template = {
  employer: { name: "", address: "" },
  basicPercent: 50,
  hraPercent: 50,
  allowances: [],
  pf: "off",
  esi: false,
  gratuity: false,
};

export type Adjustment = Readonly<{
  leave?: number | undefined;
  bonus?: number | undefined;
  arrears?: number | undefined;
  recovery?: number | undefined;
  tds?: number | undefined;
  note?: string | undefined;
}>;

/** `rate` is the full month's amount; null for a one-off. */
export type Line = Readonly<{
  name: string;
  rate?: number | null;
  amount: number;
}>;

export type SlipData = Readonly<{
  personId: string;
  month: string;
  tag: Tag;
  person: Readonly<{
    name: string;
    role: string;
    parent: string;
    pan: string;
    bank: string;
    uan: string;
    start: string;
  }>;
  employer: Employer;
  days: Readonly<{ total: number; employed: number; paid: number }>;
  leave: number;
  earn: readonly Line[];
  ded: readonly Line[];
  gross: number;
  deductions: number;
  net: number;
  tds: number;
  paidByEmployer: Readonly<{ pf: number; esi: number; gratuity: number }>;
  cost: number;
  note: string;
  paidOn: string;
}>;

/** One record reaching one reader: about to be sent, or accepted. "restored"
 * means the relay had lost it, so earlier receipts for it count for nothing. */
export type Receipt = Readonly<{
  type: string;
  key: string;
  uid: string;
  to: string;
  state: "sending" | "sent" | "restored";
}>;

type Of<T extends string, D> = Readonly<{
  k2: "people";
  v: 1;
  type: T;
  key: string;
  uid: string;
  rev: number;
  /** Milliseconds, from the founder's clock. */
  at: number;
  by: string;
  data: D;
}>;
export type PersonRecord = Of<"person", Person>;
export type TemplateRecord = Of<"template", Template>;
export type SlipRecord = Of<"slip", SlipData>;
export type MemberRecord = Of<"member", Readonly<{ show: boolean }>>;
export type ReceiptsRecord = Of<
  "receipts",
  Readonly<{ items: readonly Receipt[] }>
>;
export type PeopleRecord =
  | PersonRecord
  | TemplateRecord
  | SlipRecord
  | MemberRecord
  | ReceiptsRecord;

export const slipKey = (personId: string, month: string) =>
  `${personId}:${month}`;

/** Negative when `a` is the newer save of the same thing. */
export const newerFirst = (a: PeopleRecord, b: PeopleRecord) =>
  b.rev - a.rev || b.at - a.at || (a.uid < b.uid ? 1 : -1);

/** Newest save per key. */
export function latest<T extends PeopleRecord>(
  records: Iterable<T>,
): Map<string, T> {
  const chosen = new Map<string, T>();
  for (const record of records) {
    const held = chosen.get(record.key);
    if (!held || newerFirst(record, held) < 0) chosen.set(record.key, record);
  }
  return chosen;
}

const TYPES = ["person", "template", "slip", "member", "receipts"];
const text = (value: unknown): value is string => typeof value === "string";
const whole = (value: unknown): value is number => Number.isSafeInteger(value);

/** A record this app wrote, or undefined. The host checks a slip's sums; this
 * keeps a malformed or newer-format record off the pages. */
export function parseRecord(value: unknown): PeopleRecord | undefined {
  const record = value as PeopleRecord | null;
  if (
    !record ||
    typeof record !== "object" ||
    record.k2 !== "people" ||
    record.v !== 1 ||
    !TYPES.includes(record.type) ||
    !text(record.key) ||
    !text(record.uid) ||
    !text(record.by) ||
    !whole(record.rev) ||
    !whole(record.at) ||
    !record.data ||
    typeof record.data !== "object"
  )
    return undefined;
  switch (record.type) {
    case "person": {
      const { data } = record;
      return data.id === record.key &&
        [data.pubkey, data.name, data.start].every(text) &&
        Array.isArray(data.tags) &&
        Array.isArray(data.pay)
        ? record
        : undefined;
    }
    case "template":
      return Array.isArray(record.data.allowances) && record.data.employer
        ? record
        : undefined;
    case "slip": {
      const { data } = record;
      return record.key === slipKey(data.personId, data.month) &&
        /^\d{4}-\d{2}$/.test(data.month) &&
        text(data.paidOn) &&
        data.person &&
        data.employer &&
        data.days &&
        data.paidByEmployer &&
        Array.isArray(data.earn) &&
        Array.isArray(data.ded) &&
        [data.gross, data.deductions, data.net, data.tds, data.cost].every(
          whole,
        )
        ? record
        : undefined;
    }
    case "member":
      return typeof record.data.show === "boolean" ? record : undefined;
    case "receipts":
      return Array.isArray(record.data.items) ? record : undefined;
  }
}

/** Wrong, or undefined when the person can be saved. */
export function personProblem(person: Person, others: readonly Person[]) {
  if (!person.name.trim()) return "Enter a name.";
  if (!/^[0-9a-f]{64}$/.test(person.pubkey))
    return "Choose their Buzz account.";
  if (
    others.some(
      (other) => other.id !== person.id && other.pubkey === person.pubkey,
    )
  )
    return "Someone else in People master already has this Buzz account.";
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(person.start)) return "Enter a start date.";
  if (person.exit && (!day.test(person.exit) || person.exit < person.start))
    return "The exit date is before the start date.";
  const start = person.start.slice(0, 7);
  const [first, ...rest] = person.tags;
  if (!first || first.from !== start)
    return "The first tag must start in the month they joined.";
  if (rest.some(({ from }, index) => from <= (person.tags[index]?.from ?? "")))
    return "Each tag must start in a later month than the one before.";
  if (person.pay.some(({ from }) => !/^\d{4}-\d{2}$/.test(from)))
    return "Choose the month each pay amount starts.";
  if (new Set(person.pay.map(({ from }) => from)).size !== person.pay.length)
    return "Two pay amounts start in the same month.";
  if (person.pay.some(({ amount }) => !whole(amount) || amount <= 0))
    return "Enter pay as a whole amount in rupees.";
  if (
    person.state === "other" &&
    !(whole(person.stateAmount) && person.stateAmount > 0)
  )
    return "Enter professional tax a month as a whole amount in rupees.";
  return undefined;
}

export function templateProblem(template: Template) {
  if (!template.employer.name.trim()) return "Enter the employer's name.";
  if (!template.employer.address.trim()) return "Enter the employer's address.";
  if (!(template.basicPercent > 0 && template.basicPercent <= 100))
    return "Basic must be between 1% and 100%.";
  if (!(template.hraPercent >= 0 && template.hraPercent <= 100))
    return "HRA must be between 0% and 100%.";
  if (
    template.allowances.some(
      ({ name, amount }) => !name.trim() || !whole(amount) || amount <= 0,
    )
  )
    return "Give each allowance a name and a whole amount.";
  return undefined;
}

/** My Salary shows for anyone ever tagged Employee or Intern. */
export const isPaid = (person: Pick<Person, "tags" | "removed">) =>
  !person.removed && person.tags.some(({ tag }) => tag !== "Consultant");
