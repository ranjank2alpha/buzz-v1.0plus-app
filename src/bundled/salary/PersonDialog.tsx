import { type ReactNode, useState } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { Field } from "../../shared/design-system/ui/Field";
import { Select } from "../../shared/design-system/ui/Select";
import { rupees } from "./documents";
import { MonthSelect, messageOf, NumberInput, TextField } from "./parts";
import { addMonths, monthsBetween, PT_STATES, type PtState } from "./payroll";
import { type Person, personProblem, type Tag } from "./records";
import styles from "./Salary.module.css";

const TAGS: readonly Tag[] = ["Employee", "Intern", "Consultant"];

export type Account = Readonly<{ pubkey: string; name: string }>;

export function newPerson(id: string, today: string): Person {
  const month = today.slice(0, 7);
  return {
    id,
    pubkey: "",
    name: "",
    role: "",
    start: today,
    tags: [{ tag: "Employee", from: month }],
    pay: [],
    state: "none",
    parent: "",
    pan: "",
    bank: "",
    uan: "",
  };
}

/** The first tag always starts when they joined, and so does pay set then. */
function startingOn(person: Person, start: string): Person {
  const month = start.slice(0, 7);
  const [first, ...rest] = person.tags;
  if (!first || month.length !== 7) return { ...person, start };
  return {
    ...person,
    start,
    tags: [{ ...first, from: month }, ...rest],
    pay: person.pay.map((entry) =>
      entry.from === first.from ? { ...entry, from: month } : entry,
    ),
  };
}

/** Adds or changes one person. */
export function PersonDialog({
  person: opened,
  isNew,
  others,
  accounts,
  unlisted,
  slips,
  months,
  onSave,
  onClose,
}: {
  person: Person;
  isNew: boolean;
  others: readonly Person[];
  /** Undefined while names are being read. */
  accounts: readonly Account[] | undefined;
  /** Whether reading them failed. */
  unlisted: boolean;
  /** How many slips they have. */
  slips: number;
  months: readonly string[];
  onSave: (person: Person) => Promise<void>;
  onClose: () => void;
}) {
  const [person, setPerson] = useState(opened);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [asked, setAsked] = useState<"account" | "remove">();
  const change = (next: Partial<Person>) => {
    setPerson((current) => ({ ...current, ...next }));
    setError(undefined);
    setAsked(undefined);
  };
  const account = accounts?.find(({ pubkey }) => pubkey === person.pubkey);
  const moved = !isNew && slips > 0 && person.pubkey !== opened.pubkey;
  const ahead = monthsBetween(
    person.start.slice(0, 7) || months[0] || "",
    addMonths(months.at(-1) ?? person.start.slice(0, 7), 12),
  );
  const nextMonth = (list: readonly Readonly<{ from: string }>[]) => {
    const used = list.reduce(
      (latest, { from }) => (from > latest ? from : latest),
      "",
    );
    const now = months.at(-1) ?? "";
    return used && used >= now ? addMonths(used, 1) : now;
  };

  async function save(next: Person) {
    if (!next.removed) {
      const problem = personProblem(next, others);
      if (problem) return setError(problem);
      if (moved && asked !== "account") return setAsked("account");
    }
    setBusy(true);
    setError(undefined);
    try {
      await onSave(next);
    } catch (cause) {
      setError(messageOf(cause));
      setBusy(false);
    }
  }
  const list = (
    title: string,
    rows: ReactNode,
    add: () => void,
    text: string,
  ) => (
    <section className={styles.stack} aria-label={title}>
      <h3 className="text-label">{title}</h3>
      {rows}
      <div>
        <Button size="sm" onClick={add}>
          {text}
        </Button>
      </div>
    </section>
  );

  return (
    <Dialog
      open
      size="wide"
      title={isNew ? "Add person" : opened.name}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      dismissOnOutsideClick={false}
      leadingActions={
        !isNew &&
        slips === 0 && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              asked === "remove"
                ? void save({ ...opened, removed: true })
                : setAsked("remove")
            }
          >
            {asked === "remove" ? "Yes, remove them" : "Remove"}
          </Button>
        )
      }
      actions={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() => void save(person)}
          >
            {asked === "account" ? "Yes, send their slips" : "Save"}
          </Button>
        </>
      }
    >
      <div className={styles.stack}>
        <div className={styles.fields}>
          <Select
            label="Buzz account"
            variant="field"
            size="sm"
            placeholder={
              accounts
                ? "Choose a person"
                : unlisted
                  ? "Not available: close this and choose Try again"
                  : "Reading names…"
            }
            disabled={!accounts}
            value={person.pubkey}
            valueLabel={
              account?.name ??
              (person.pubkey ? `${person.pubkey.slice(0, 8)}…` : undefined)
            }
            onValueChange={(pubkey) => {
              const name = accounts?.find(
                (item) => item.pubkey === pubkey,
              )?.name;
              change({ pubkey, name: person.name || name || "" });
            }}
            groups={[
              {
                label: "Buzz account",
                options: (accounts ?? []).map(({ pubkey, name }) => ({
                  value: pubkey,
                  label: name,
                })),
              },
            ]}
          />
          <TextField
            label="Name on the slip"
            value={person.name}
            onChange={(name) => change({ name })}
          />
          <TextField
            label="Designation"
            optional
            value={person.role}
            onChange={(role) => change({ role })}
          />
          <TextField
            label="Start date"
            type="date"
            value={person.start}
            onChange={(start) => {
              setPerson((current) => startingOn(current, start));
              setError(undefined);
            }}
          />
          <TextField
            label="Exit date"
            type="date"
            optional
            value={person.exit ?? ""}
            onChange={(exit) => change({ exit: exit || undefined })}
          />
        </div>
        {list(
          "Tag",
          person.tags.map((entry, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place, in order
            <div key={index} className={styles.bar}>
              <Select
                label="Tag"
                variant="field"
                size="sm"
                value={entry.tag}
                valueLabel={entry.tag}
                onValueChange={(tag) =>
                  change({
                    tags: person.tags.map((item, at) =>
                      at === index ? { ...item, tag: tag as Tag } : item,
                    ),
                  })
                }
                groups={[
                  {
                    label: "Tag",
                    options: TAGS.map((tag) => ({ value: tag, label: tag })),
                  },
                ]}
              />
              {index === 0 ? (
                <p className={styles.meta}>From the start date</p>
              ) : (
                <>
                  <MonthSelect
                    label="From"
                    value={entry.from}
                    months={ahead}
                    onChange={(from) =>
                      change({
                        tags: person.tags.map((item, at) =>
                          at === index ? { ...item, from } : item,
                        ),
                      })
                    }
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      change({
                        tags: person.tags.filter((_, at) => at !== index),
                      })
                    }
                  >
                    Remove
                  </Button>
                </>
              )}
            </div>
          )),
          () =>
            change({
              tags: [
                ...person.tags,
                { tag: "Employee", from: nextMonth(person.tags) },
              ],
            }),
          "Change tag from a month",
        )}
        {list(
          "Pay",
          person.pay.map((entry, index) => {
            const intern =
              person.tags.filter(({ from }) => from <= entry.from).at(-1)
                ?.tag === "Intern";
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place, in order
              <div key={index} className={styles.bar}>
                <Field
                  label={intern ? "Stipend a month (₹)" : "Annual CTC (₹)"}
                  description={
                    entry.amount > 0
                      ? `${rupees(entry.amount)} ${intern ? "a month" : "a year"}`
                      : undefined
                  }
                >
                  <NumberInput
                    value={entry.amount === 0 ? undefined : entry.amount}
                    onChange={(amount) =>
                      change({
                        pay: person.pay.map((item, at) =>
                          at === index
                            ? { ...item, amount: amount ?? 0 }
                            : item,
                        ),
                      })
                    }
                  />
                </Field>
                <MonthSelect
                  label="From"
                  value={entry.from}
                  months={ahead}
                  onChange={(from) =>
                    change({
                      pay: person.pay.map((item, at) =>
                        at === index ? { ...item, from } : item,
                      ),
                    })
                  }
                />
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    change({ pay: person.pay.filter((_, at) => at !== index) })
                  }
                >
                  Remove
                </Button>
              </div>
            );
          }),
          () =>
            change({
              pay: [
                ...person.pay,
                {
                  from: person.pay.length
                    ? nextMonth(person.pay)
                    : person.start.slice(0, 7),
                  amount: 0,
                },
              ],
            }),
          person.pay.length ? "Change pay from a month" : "Set pay",
        )}
        <p className={styles.meta}>
          Paid months never change. When an Intern becomes an Employee, set
          their CTC from that month.
        </p>
        <div className={styles.fields}>
          <Select
            label="Professional tax"
            variant="field"
            size="sm"
            value={person.state}
            valueLabel={PT_STATES[person.state]}
            onValueChange={(state) => change({ state: state as PtState })}
            groups={[
              {
                label: "Professional tax",
                options: Object.entries(PT_STATES).map(([value, label]) => ({
                  value,
                  label,
                })),
              },
            ]}
          />
          {person.state === "other" && (
            <Field label="Professional tax a month (₹)">
              <NumberInput
                value={person.stateAmount}
                onChange={(stateAmount) => change({ stateAmount })}
              />
              <span className={styles.meta}>
                Taken every month whatever the pay. If their state has slabs or
                collects it half-yearly, change this when the amount changes.
              </span>
            </Field>
          )}
          <TextField
            label="Parent or spouse's name"
            optional
            value={person.parent}
            onChange={(parent) => change({ parent })}
          />
          <TextField
            label="PAN"
            optional
            value={person.pan}
            onChange={(pan) => change({ pan: pan.toUpperCase() })}
          />
          <TextField
            label="Bank account"
            optional
            value={person.bank}
            onChange={(bank) => change({ bank })}
          />
          <TextField
            label="UAN"
            optional
            value={person.uan}
            onChange={(uan) => change({ uan })}
          />
        </div>
        {asked === "account" && (
          <p role="alert" className={styles.problem}>
            {account?.name ?? "The new account"} will receive all {slips} of{" "}
            {opened.name}'s salary slips. This can't be taken back. Is this the
            right person?
          </p>
        )}
        {error && (
          <p role="alert" className={styles.problem}>
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
