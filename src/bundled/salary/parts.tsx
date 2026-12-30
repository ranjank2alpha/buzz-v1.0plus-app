/** Fork (My Salary, design section 13): fields and tables both pages use. */
import { type ReactNode, useState } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import { Field } from "../../shared/design-system/ui/Field";
import { Input } from "../../shared/design-system/ui/Input";
import { Select } from "../../shared/design-system/ui/Select";
import {
  dayName,
  monthName,
  netInWords,
  otherDeductions,
  rupees,
  saveFile,
  slipFacts,
  slipsPdf,
  slipTitle,
  statementPdf,
  totals,
} from "./documents";
import { monthsBetween } from "./payroll";
import type { SlipData } from "./records";
import styles from "./Salary.module.css";

export const messageOf = (cause: unknown) =>
  cause instanceof Error
    ? cause.message
    : typeof cause === "string"
      ? cause
      : "Something went wrong.";

export function localDay(now = new Date()) {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** A number box that keeps what is typed. Empty reads as undefined, anything
 * that is not a number as NaN, which no save accepts. */
export function NumberInput({
  value,
  onChange,
  decimals = false,
  ...props
}: {
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  decimals?: boolean;
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  const read = (typed: string) => {
    const clean = typed.replaceAll(",", "").trim();
    if (!clean) return undefined;
    return (decimals ? /^\d+(\.\d+)?$/ : /^\d+$/).test(clean)
      ? Number(clean)
      : Number.NaN;
  };
  // Someone else's change to the value replaces what was typed.
  const shown = Object.is(read(text), value)
    ? text
    : value === undefined || Number.isNaN(value)
      ? ""
      : String(value);
  return (
    <Input
      {...props}
      type="text"
      inputMode={decimals ? "decimal" : "numeric"}
      controlSize="sm"
      value={shown}
      aria-invalid={Number.isNaN(value) || undefined}
      onChange={(event) => {
        setText(event.target.value);
        onChange(read(event.target.value));
      }}
    />
  );
}

export function TextField({
  label,
  value,
  onChange,
  type = "text",
  optional,
  description,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "date";
  optional?: boolean;
  description?: string;
}) {
  return (
    <Field label={label} optional={!!optional} description={description}>
      <Input
        type={type}
        controlSize="sm"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

export function MonthSelect({
  label,
  value,
  months,
  onChange,
}: {
  label: string;
  value: string;
  months: readonly string[];
  onChange: (month: string) => void;
}) {
  return (
    <Select
      label={label}
      variant="field"
      size="sm"
      value={value}
      valueLabel={value ? monthName(value) : undefined}
      onValueChange={onChange}
      groups={[
        {
          label,
          options: [...new Set([...months, ...(value ? [value] : [])])]
            .sort()
            .reverse()
            .map((month) => ({ value: month, label: monthName(month) })),
        },
      ]}
    />
  );
}

/** Runs one download at a time and says how it went. */
export function DownloadButton({
  children,
  make,
}: {
  children: ReactNode;
  make: () => Readonly<{ file: Blob; name: string }>;
}) {
  const [state, setState] = useState<"idle" | "busy" | "saved">("idle");
  const [error, setError] = useState<string>();
  return (
    <div className={styles.bar}>
      <Button
        size="sm"
        loading={state === "busy"}
        onClick={() => {
          setState("busy");
          setError(undefined);
          void (async () => {
            const { file, name } = make();
            await saveFile(file, name);
          })().then(
            () => setState("saved"),
            (cause: unknown) => {
              setState("idle");
              setError(messageOf(cause));
            },
          );
        }}
      >
        {children}
      </Button>
      <span role="status" className={styles.meta}>
        {state === "saved" ? "Saved to Downloads" : ""}
      </span>
      {error && (
        <p role="alert" className={styles.problem}>
          {error}
        </p>
      )}
    </div>
  );
}

export function SlipView({ slip }: { slip: SlipData }) {
  const title = slipTitle(slip);
  const { pf, esi } = slip.paidByEmployer;
  return (
    <section className={styles.stack} aria-label={title}>
      <div className={`${styles.bar} ${styles.spread}`}>
        <div>
          <h2 className="text-heading">{title}</h2>
          <p className={styles.meta}>
            {slip.employer.name}, {slip.employer.address}
          </p>
        </div>
        <DownloadButton
          key={slip.month}
          make={() => ({
            file: slipsPdf([slip]),
            name: `${title}, ${slip.person.name}.pdf`,
          })}
        >
          Download PDF
        </DownloadButton>
      </div>
      <dl className={styles.facts}>
        {slipFacts(slip).map(([name, value]) => (
          <div key={name}>
            <dt className={styles.meta}>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className={styles.two}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">Earnings</th>
              <th scope="col" className={styles.number}>
                Full month
              </th>
              <th scope="col" className={styles.number}>
                This month
              </th>
            </tr>
          </thead>
          <tbody>
            {slip.earn.map((line) => (
              <tr key={line.name}>
                <td>{line.name}</td>
                <td className={styles.number}>
                  {line.rate == null ? "" : rupees(line.rate)}
                </td>
                <td className={styles.number}>{rupees(line.amount)}</td>
              </tr>
            ))}
            <tr className={styles.total}>
              <td>Gross pay</td>
              <td />
              <td className={styles.number}>{rupees(slip.gross)}</td>
            </tr>
          </tbody>
        </table>
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">Deductions</th>
              <th scope="col" className={styles.number}>
                This month
              </th>
            </tr>
          </thead>
          <tbody>
            {slip.ded.map((line) => (
              <tr key={line.name}>
                <td>{line.name}</td>
                <td className={styles.number}>{rupees(line.amount)}</td>
              </tr>
            ))}
            <tr className={styles.total}>
              <td>Total deductions</td>
              <td className={styles.number}>{rupees(slip.deductions)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div>
        <span className={styles.meta}>Net pay</span>
        <div className="text-title">{rupees(slip.net)}</div>
        <span>{netInWords(slip.net)}</span>
      </div>
      {(pf > 0 || esi > 0) && (
        <p className={styles.meta}>
          Paid by the employer on top: PF {rupees(pf)}, ESI {rupees(esi)}
        </p>
      )}
      {slip.note && <p>Note: {slip.note}</p>}
    </section>
  );
}

/** A statement for a range of salary months: the table and its PDF. */
export function Statement({
  slips,
  everyone = false,
  children,
}: {
  slips: readonly SlipData[];
  /** Adds the name and cost columns founders see. */
  everyone?: boolean;
  children?: ReactNode;
}) {
  const months = slips.map(({ month }) => month).sort();
  const first = months[0] ?? "";
  const last = months.at(-1) ?? "";
  const [range, setRange] = useState<Readonly<{ from: string; to: string }>>();
  const from = range?.from ?? first;
  const to = range?.to ?? last;
  const options = first ? monthsBetween(first, last) : [];
  const shown = slips
    .filter(({ month }) => month >= from && month <= to)
    .sort(
      (a, b) =>
        (everyone ? a.person.name.localeCompare(b.person.name) : 0) ||
        (a.month < b.month ? -1 : 1),
    );
  const sum = totals(shown);
  return (
    <section className={styles.stack} aria-label="Salary statement">
      <div className={`${styles.bar} ${styles.spread}`}>
        <h2 className="text-heading">Salary statement</h2>
        {first && (
          <div className={styles.bar}>
            <MonthSelect
              label="From"
              value={from}
              months={options}
              onChange={(month) =>
                setRange({ from: month, to: month > to ? month : to })
              }
            />
            <MonthSelect
              label="To"
              value={to}
              months={options}
              onChange={(month) =>
                setRange({ from: month < from ? month : from, to: month })
              }
            />
          </div>
        )}
      </div>
      {children}
      {shown.length ? (
        <>
          <div className={styles.scroll}>
            <table className={styles.table}>
              <thead>
                <tr>
                  {everyone && <th scope="col">Name</th>}
                  <th scope="col">Month</th>
                  <th scope="col">Date paid</th>
                  <th scope="col" className={styles.number}>
                    Gross
                  </th>
                  <th scope="col" className={styles.number}>
                    TDS
                  </th>
                  <th scope="col" className={styles.number}>
                    Other deductions
                  </th>
                  <th scope="col" className={styles.number}>
                    Net pay
                  </th>
                  {everyone && (
                    <th scope="col" className={styles.number}>
                      Cost to firm
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {shown.map((slip) => (
                  <tr key={`${slip.personId}:${slip.month}`}>
                    {everyone && <td>{slip.person.name}</td>}
                    <td>{monthName(slip.month)}</td>
                    <td>{dayName(slip.paidOn)}</td>
                    <td className={styles.number}>{rupees(slip.gross)}</td>
                    <td className={styles.number}>{rupees(slip.tds)}</td>
                    <td className={styles.number}>
                      {rupees(otherDeductions(slip))}
                    </td>
                    <td className={styles.number}>{rupees(slip.net)}</td>
                    {everyone && (
                      <td className={styles.number}>{rupees(slip.cost)}</td>
                    )}
                  </tr>
                ))}
                <tr className={styles.total}>
                  <td colSpan={everyone ? 3 : 2}>Total</td>
                  <td className={styles.number}>{rupees(sum.gross)}</td>
                  <td className={styles.number}>{rupees(sum.tds)}</td>
                  <td className={styles.number}>{rupees(sum.other)}</td>
                  <td className={styles.number}>{rupees(sum.net)}</td>
                  {everyone && (
                    <td className={styles.number}>{rupees(sum.cost)}</td>
                  )}
                </tr>
              </tbody>
            </table>
          </div>
          <DownloadButton
            key={`${from}:${to}:${shown.length}`}
            make={() => ({
              file: statementPdf(shown, from, to, everyone),
              name: `Salary statement ${from} to ${to}${everyone ? "" : `, ${shown[0]?.person.name}`}.pdf`,
            })}
          >
            Download PDF
          </DownloadButton>
        </>
      ) : (
        <p>No paid salaries in this period.</p>
      )}
    </section>
  );
}
