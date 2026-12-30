/** Fork (My Salary, design section 13): who is on Pay salaries for a month,
 * and what their slip would say. */
import { type Draft, draftSlip, firstDay, lastDay, tagIn } from "./payroll";
import {
  type Adjustment,
  type Person,
  type SlipData,
  slipKey,
  type Tag,
} from "./records";
import type { HeldSlip, PeopleSnapshot } from "./store";

/** What a founder typed for one person and month, until it is paid. */
export type Entry = Readonly<{
  adjustment: Adjustment;
  held?: boolean | undefined;
  paidOn?: string | undefined;
}>;
/** By `slipKey`. Someone who has left is listed once they have an entry. */
export type Entries = Readonly<Record<string, Entry>>;

export type PayRow = Readonly<{
  key: string;
  personId: string;
  name: string;
  leaver: boolean;
  entry: Entry;
  paidOn: string;
  slip?: HeldSlip | undefined;
  lost: boolean;
  draft?: Draft | undefined;
}>;

const paidTag = (tag: Tag | undefined) =>
  tag === "Employee" || tag === "Intern";
const EMPTY: Entry = { adjustment: {} };

/** TDS on the person's latest slip before `month` under the same tag. */
export function lastTds(
  slips: PeopleSnapshot["slips"],
  person: Person,
  month: string,
) {
  const tag = tagIn(person, month)?.tag;
  let latest: SlipData | undefined;
  for (const { data } of slips.values())
    if (
      data.personId === person.id &&
      data.month < month &&
      data.tag === tag &&
      data.days.employed > 0 &&
      (!latest || data.month > latest.month)
    )
      latest = data;
  return latest?.tds;
}

export const hasLeft = (person: Person, month: string) =>
  !!person.exit && person.exit < firstDay(month);

/** People who left before `month` and could still be owed something. */
export const leavers = (people: readonly Person[], month: string) =>
  people.filter(
    (person) =>
      hasLeft(person, month) &&
      paidTag(tagIn(person, person.exit?.slice(0, 7) ?? month)?.tag),
  );

export function payRows(
  snapshot: Pick<PeopleSnapshot, "people" | "template" | "slips" | "lost">,
  month: string,
  entries: Entries,
  paidOn: string,
): PayRow[] {
  const rows: PayRow[] = [];
  for (const person of snapshot.people) {
    const key = slipKey(person.id, month);
    const slip = snapshot.slips.get(key);
    const lost = snapshot.lost.has(key);
    const leaver = hasLeft(person, month);
    const employed =
      !leaver &&
      person.start <= lastDay(month) &&
      paidTag(tagIn(person, month)?.tag);
    const typed = entries[key];
    if (!slip && !lost && !employed && !(leaver && typed)) continue;
    const entry = typed ?? EMPTY;
    rows.push({
      key,
      personId: person.id,
      name: slip?.data.person.name ?? person.name,
      leaver,
      entry,
      paidOn: entry.paidOn ?? paidOn,
      slip,
      lost,
      draft:
        slip || lost
          ? undefined
          : snapshot.template
            ? draftSlip(
                person,
                snapshot.template,
                month,
                entry.adjustment,
                leaver ? undefined : lastTds(snapshot.slips, person, month),
              )
            : { ok: false, reason: "Save the Salary template first." },
    });
  }
  return rows;
}

/** The ticked rows that are not paid yet, as slips; throws on the first one
 * that can't be. */
export function slipsToPay(rows: readonly PayRow[], today: string): SlipData[] {
  return rows
    .filter((row) => !row.slip && !row.lost && !row.entry.held)
    .map((row) => {
      if (!row.draft?.ok)
        throw new Error(
          `${row.name}: ${row.draft?.reason ?? "Can't be paid."} Untick them to pay the others.`,
        );
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.paidOn))
        throw new Error(`${row.name}: enter the date paid.`);
      if (row.paidOn > today)
        throw new Error(`${row.name}: the date paid can't be in the future.`);
      if (row.paidOn < firstDay(row.draft.slip.month))
        throw new Error(
          `${row.name}: the date paid is before the month being paid.`,
        );
      return { ...row.draft.slip, paidOn: row.paidOn };
    });
}

/** The slips to write, if they still say what the founder was shown. */
export function confirmUnchanged(
  shown: readonly SlipData[],
  now: readonly SlipData[],
) {
  if (JSON.stringify(shown) !== JSON.stringify(now))
    throw new Error(
      "Something changed since these figures were shown. Check them and try again.",
    );
  return now;
}
