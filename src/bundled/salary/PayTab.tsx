import { Fragment, useEffect, useState } from "react";
import { Badge } from "../../shared/design-system/ui/Badge";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { Field } from "../../shared/design-system/ui/Field";
import { Input } from "../../shared/design-system/ui/Input";
import { Select } from "../../shared/design-system/ui/Select";
import { dayName, monthName, rupees } from "./documents";
import {
  confirmUnchanged,
  type Entries,
  type Entry,
  leavers,
  type PayRow,
  payRows,
  slipsToPay,
} from "./pay";
import {
  localDay,
  MonthSelect,
  messageOf,
  NumberInput,
  TextField,
} from "./parts";
import { type Adjustment, slipKey } from "./records";
import styles from "./Salary.module.css";
import type { PeopleSnapshot, PeopleStore } from "./store";

const stateText = (row: PayRow) => {
  if (row.lost) return "Slip missing";
  if (row.slip?.state === "checking") return "Checking";
  if (row.slip?.state === "sending") return "Paid, sending";
  if (row.slip) return "Paid";
  return row.entry.held ? "On hold" : "Not paid";
};

/** Month end: who is paid, when and how much. */
export function PayTab({
  store,
  snapshot,
  entries,
  onEntries,
  months,
}: {
  store: PeopleStore;
  snapshot: PeopleSnapshot;
  entries: Entries;
  onEntries: (change: (entries: Entries) => Entries) => void;
  months: readonly string[];
}) {
  const [today, setToday] = useState(() => localDay());
  useEffect(() => {
    const timer = setInterval(() => setToday(localDay()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const [month, setMonth] = useState(() => {
    // The first half of a month is still last month's payroll.
    const [now, before] = [months.at(-1) ?? "", months.at(-2)];
    return +today.slice(8) <= 15 && before ? before : now;
  });
  // Today, until a founder picks another day.
  const [chosenDay, setPaidOn] = useState<string>();
  const paidOn = chosenDay ?? today;
  const [adjusting, setAdjusting] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const rows = payRows(snapshot, month, entries, paidOn);
  const due = rows.filter((row) => !row.slip && !row.lost && !row.entry.held);
  const net = rows.reduce(
    (sum, row) =>
      sum +
      (row.slip?.data.net ??
        (row.draft?.ok && !row.entry.held ? row.draft.slip.net : 0)),
    0,
  );
  const adjusted = rows.find((row) => row.key === adjusting);
  const gone = leavers(snapshot.people, month).filter(
    ({ id }) => !rows.some(({ personId }) => personId === id),
  );
  const change = (key: string, next: Partial<Entry>) =>
    onEntries((current) => ({
      ...current,
      [key]: { ...(current[key] ?? { adjustment: {} }), ...next },
    }));

  async function pay() {
    setError(undefined);
    setMessage(undefined);
    try {
      const shown = slipsToPay(rows, today);
      const paid = await store.pay((now) =>
        confirmUnchanged(
          shown,
          slipsToPay(payRows(now, month, entries, paidOn), today),
        ),
      );
      if (!paid) return;
      onEntries((current) =>
        Object.fromEntries(
          Object.entries(current).filter(
            ([key]) =>
              !shown.some((slip) => key === slipKey(slip.personId, month)),
          ),
        ),
      );
      setMessage(
        `${shown.length} ${shown.length === 1 ? "salary" : "salaries"} for ${monthName(month)} marked as paid.`,
      );
    } catch (cause) {
      setError(messageOf(cause));
    }
  }

  return (
    <section className={styles.stack} aria-label="Pay salaries">
      <div className={styles.bar}>
        <MonthSelect
          label="Month"
          value={month}
          months={months}
          onChange={(next) => {
            setMonth(next);
            setMessage(undefined);
            setError(undefined);
          }}
        />
        <TextField
          label="Date paid, for everyone"
          type="date"
          value={paidOn}
          onChange={setPaidOn}
        />
        {gone.length > 0 && (
          <Select
            label="Add someone who has left"
            variant="field"
            size="sm"
            placeholder="Choose a person"
            value=""
            onValueChange={(id) => change(slipKey(id, month), {})}
            groups={[
              {
                label: "Left before this month",
                options: gone.map(({ id, name }) => ({
                  value: id,
                  label: name,
                })),
              },
            ]}
          />
        )}
      </div>
      <p className={styles.meta}>
        Untick someone to hold their salary. TDS is copied from their last slip;
        change it if needed.
      </p>
      {rows.length ? (
        <div className={styles.scroll}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Date paid</th>
                <th scope="col" className={styles.number}>
                  Paid days
                </th>
                <th scope="col" className={styles.number}>
                  Gross
                </th>
                <th scope="col">TDS</th>
                <th scope="col" className={styles.number}>
                  Net pay
                </th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Adjust</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const locked = !!row.slip || row.lost;
                const slip =
                  row.slip?.data ??
                  (row.draft?.ok ? row.draft.slip : undefined);
                const twice = snapshot.doubled.get(row.key);
                const trouble = row.lost
                  ? "The relay no longer has this slip. Restore your backup in People master."
                  : row.draft && !row.draft.ok
                    ? row.draft.reason
                    : row.draft?.ok
                      ? row.draft.warning
                      : undefined;
                return (
                  <Fragment key={row.key}>
                    <tr>
                      <td>
                        <Checkbox
                          label={row.name}
                          checked={locked || !row.entry.held}
                          disabled={locked || snapshot.busy}
                          onCheckedChange={(on) =>
                            change(row.key, { held: !on })
                          }
                        />
                      </td>
                      <td className={styles.date}>
                        {row.slip ? (
                          dayName(row.slip.data.paidOn)
                        ) : (
                          <Input
                            type="date"
                            controlSize="sm"
                            aria-label={`Date paid to ${row.name}`}
                            max={today}
                            disabled={locked || row.entry.held}
                            value={row.paidOn}
                            onChange={(event) =>
                              change(row.key, {
                                paidOn: event.target.value || undefined,
                              })
                            }
                          />
                        )}
                      </td>
                      <td className={styles.number}>
                        {slip ? `${slip.days.paid} of ${slip.days.total}` : ""}
                      </td>
                      <td className={styles.number}>
                        {slip ? rupees(slip.gross) : ""}
                      </td>
                      <td className={styles.amount}>
                        {locked ? (
                          slip && rupees(slip.tds)
                        ) : (
                          <NumberInput
                            aria-label={`TDS for ${row.name}`}
                            placeholder={slip ? String(slip.tds) : "Enter"}
                            value={row.entry.adjustment.tds}
                            onChange={(tds) =>
                              change(row.key, {
                                adjustment: { ...row.entry.adjustment, tds },
                              })
                            }
                          />
                        )}
                      </td>
                      <td className={styles.number}>
                        {slip ? rupees(slip.net) : ""}
                      </td>
                      <td>
                        <Badge>{stateText(row)}</Badge>
                      </td>
                      <td>
                        {!locked && (
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={`Adjust ${row.name}`}
                            onClick={() => setAdjusting(row.key)}
                          >
                            Adjust
                          </Button>
                        )}
                      </td>
                    </tr>
                    {twice && slip && (
                      <tr className={styles.detail}>
                        <td colSpan={8}>
                          <p className={styles.problem}>
                            Two founders paid this at once:{" "}
                            {twice.map(rupees).join(" and ")}. The slip of{" "}
                            {rupees(slip.net)} counts. Check that the money was
                            not sent twice.
                          </p>
                        </td>
                      </tr>
                    )}
                    {trouble && !row.entry.held && (
                      <tr className={styles.detail}>
                        <td colSpan={8}>
                          <p className={styles.problem}>{trouble}</p>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              <tr className={styles.total}>
                <td colSpan={5}>Total, not counting anyone on hold</td>
                <td className={styles.number}>{rupees(net)}</td>
                <td colSpan={2} />
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <p>Nobody is due a salary for {monthName(month)}.</p>
      )}
      <div className={styles.bar}>
        <Button
          variant="primary"
          disabled={!due.length || snapshot.busy}
          onClick={() => void pay()}
        >
          {due.length
            ? `Mark ${due.length} ${due.length === 1 ? "salary" : "salaries"} as paid…`
            : "Nothing left to mark"}
        </Button>
        <span role="status">{message}</span>
      </div>
      {error && (
        <p role="alert" className={styles.problem}>
          {error}
        </p>
      )}
      {adjusted && (
        <AdjustDialog
          key={adjusted.key}
          row={adjusted}
          month={month}
          onClose={() => setAdjusting(undefined)}
          onSave={(adjustment) => {
            change(adjusted.key, { adjustment });
            setAdjusting(undefined);
          }}
        />
      )}
    </section>
  );
}

const AMOUNTS = [
  ["bonus", "Bonus (₹)"],
  ["arrears", "Arrears to pay (₹)"],
  ["recovery", "Recovery to deduct (₹)"],
] as const;

function AdjustDialog({
  row,
  month,
  onSave,
  onClose,
}: {
  row: PayRow;
  month: string;
  onSave: (adjustment: Adjustment) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<Adjustment>(row.entry.adjustment);
  const [error, setError] = useState<string>();
  const set = (change: Adjustment) => {
    setDraft((current) => ({ ...current, ...change }));
    setError(undefined);
  };
  return (
    <Dialog
      open
      title={`Adjust ${row.name}, ${monthName(month)}`}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      actions={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              const amounts = [draft.bonus, draft.arrears, draft.recovery];
              if (amounts.some((amount) => Number.isNaN(amount)))
                return setError("Enter whole amounts in rupees.");
              if (Number.isNaN(draft.leave) || ((draft.leave ?? 0) * 2) % 1)
                return setError("Enter leave in full or half days.");
              if ((draft.note?.length ?? 0) > 500)
                return setError("Keep the note under 500 characters.");
              if ((draft.arrears || draft.recovery) && !draft.note?.trim())
                return setError(
                  "Say in the note which month the correction is for.",
                );
              onSave(draft);
            }}
          >
            Done
          </Button>
        </>
      }
    >
      <div className={styles.stack}>
        <div className={styles.fields}>
          {!row.leaver && (
            <Field label="Unpaid leave (days)" optional>
              <NumberInput
                decimals
                value={draft.leave}
                onChange={(leave) => set({ leave })}
              />
            </Field>
          )}
          {AMOUNTS.map(([field, label]) => (
            <Field key={field} label={label} optional>
              <NumberInput
                value={draft[field]}
                onChange={(amount) => set({ [field]: amount })}
              />
            </Field>
          ))}
        </div>
        <TextField
          label="Note"
          optional={!(draft.arrears || draft.recovery)}
          description="Shown on their slip. For arrears or recovery, say which month it corrects."
          value={draft.note ?? ""}
          onChange={(note) => set({ note })}
        />
        {error && (
          <p role="alert" className={styles.problem}>
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
