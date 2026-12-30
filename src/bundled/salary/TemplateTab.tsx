import { useState } from "react";
import { Button } from "../../shared/design-system/ui/Button";
import { Checkbox } from "../../shared/design-system/ui/Checkbox";
import { Field } from "../../shared/design-system/ui/Field";
import { Select } from "../../shared/design-system/ui/Select";
import { rupees } from "./documents";
import { messageOf, NumberInput, TextField } from "./parts";
import { splitCtc } from "./payroll";
import { TEMPLATE_V0, type Template, templateProblem } from "./records";
import styles from "./Salary.module.css";
import type { PeopleSnapshot, PeopleStore } from "./store";

const PF = {
  off: "Off",
  ceiling: "12% of wages up to ₹25,000",
  actual: "12% of full wages",
} as const;

/** How an annual CTC becomes a monthly slip. */
export function TemplateTab({
  store,
  snapshot,
}: {
  store: PeopleStore;
  snapshot: PeopleSnapshot;
}) {
  const [opened, setOpened] = useState(() => ({
    rev: store.templateRev(),
    template: snapshot.template ?? TEMPLATE_V0,
  }));
  const [template, setTemplate] = useState<Template>(opened.template);
  const [ctc, setCtc] = useState<number | undefined>(1_200_000);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const change = (next: Partial<Template>) => {
    setTemplate((current) => ({ ...current, ...next }));
    setMessage(undefined);
    setError(undefined);
  };
  const stale =
    store.templateRev() !== opened.rev &&
    JSON.stringify(snapshot.template) !== JSON.stringify(opened.template);
  const problem = templateProblem(template);
  const split = ctc && ctc > 0 ? splitCtc(ctc, template) : undefined;
  const allowance = (
    index: number,
    next: Partial<{ name: string; amount: number }>,
  ) =>
    change({
      allowances: template.allowances.map((item, at) =>
        at === index ? { ...item, ...next } : item,
      ),
    });

  async function save() {
    if (problem) return setError(problem);
    try {
      const confirmed = await store.saveTemplate(template, opened.rev);
      setOpened({ rev: store.templateRev(), template });
      setMessage(
        confirmed
          ? "Saved. It applies to salaries not paid yet."
          : "Not confirmed as saved yet. Buzz keeps trying.",
      );
    } catch (cause) {
      setError(messageOf(cause));
    }
  }

  return (
    <div className={styles.two}>
      <section className={styles.stack} aria-label="Salary template">
        <TextField
          label="Employer's name"
          value={template.employer.name}
          onChange={(name) =>
            change({ employer: { ...template.employer, name } })
          }
        />
        <TextField
          label="Employer's address"
          value={template.employer.address}
          onChange={(address) =>
            change({ employer: { ...template.employer, address } })
          }
        />
        <div className={styles.fields}>
          <Field label="Basic, % of monthly CTC">
            <NumberInput
              decimals
              value={template.basicPercent}
              onChange={(value) => change({ basicPercent: value ?? 0 })}
            />
          </Field>
          <Field label="HRA, % of Basic">
            <NumberInput
              decimals
              value={template.hraPercent}
              onChange={(value) => change({ hraPercent: value ?? 0 })}
            />
          </Field>
          <Select
            label="Provident fund"
            variant="field"
            size="sm"
            value={template.pf}
            valueLabel={PF[template.pf]}
            onValueChange={(pf) => change({ pf: pf as Template["pf"] })}
            groups={[
              {
                label: "Provident fund",
                options: Object.entries(PF).map(([value, label]) => ({
                  value,
                  label,
                })),
              },
            ]}
          />
        </div>
        <Checkbox
          label="ESI, for wages up to ₹21,000 a month"
          checked={template.esi}
          onCheckedChange={(esi) => change({ esi })}
        />
        <Checkbox
          label="Set gratuity aside within the CTC"
          checked={template.gratuity}
          onCheckedChange={(gratuity) => change({ gratuity })}
        />
        <h3 className="text-label">Extra monthly allowances</h3>
        {template.allowances.map((item, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place, in order
          <div key={index} className={styles.bar}>
            <TextField
              label="Name"
              value={item.name}
              onChange={(name) => allowance(index, { name })}
            />
            <Field label="Amount a month (₹)">
              <NumberInput
                value={item.amount === 0 ? undefined : item.amount}
                onChange={(amount) => allowance(index, { amount: amount ?? 0 })}
              />
            </Field>
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                change({
                  allowances: template.allowances.filter(
                    (_, at) => at !== index,
                  ),
                })
              }
            >
              Remove
            </Button>
          </div>
        ))}
        <div>
          <Button
            size="sm"
            onClick={() =>
              change({
                allowances: [...template.allowances, { name: "", amount: 0 }],
              })
            }
          >
            Add allowance
          </Button>
        </div>
        <div className={styles.bar}>
          <Button
            variant="primary"
            disabled={snapshot.busy}
            onClick={() => void save()}
          >
            Save template
          </Button>
          <span role="status">{message}</span>
        </div>
        {stale && (
          <div role="alert" className={styles.bar}>
            <p className={styles.problem}>
              Another founder changed the template.
            </p>
            <Button
              size="sm"
              onClick={() => {
                const next = snapshot.template ?? TEMPLATE_V0;
                setOpened({ rev: store.templateRev(), template: next });
                setTemplate(next);
              }}
            >
              Show theirs
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className={styles.problem}>
            {error}
          </p>
        )}
      </section>
      <section className={styles.stack} aria-label="Try a CTC">
        <Field label="Annual CTC to try (₹)">
          <NumberInput value={ctc} onChange={setCtc} />
        </Field>
        {split && Number.isFinite(split.special) && (
          <>
            <table className={styles.table}>
              <tbody>
                {split.earn.map((line, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: two allowances may share a name while typing
                  <tr key={index}>
                    <td>{line.name}</td>
                    <td className={styles.number}>{rupees(line.rate)}</td>
                  </tr>
                ))}
                <tr className={styles.total}>
                  <td>Gross pay a month</td>
                  <td className={styles.number}>{rupees(split.gross)}</td>
                </tr>
                {(
                  [
                    ["Employer PF", split.employerPf],
                    ["Employer ESI", split.employerEsi],
                    ["Gratuity set aside", split.gratuity],
                  ] as const
                )
                  .filter(([, amount]) => amount > 0)
                  .map(([name, amount]) => (
                    <tr key={name}>
                      <td>{name}</td>
                      <td className={styles.number}>{rupees(amount)}</td>
                    </tr>
                  ))}
                <tr className={styles.total}>
                  <td>Monthly CTC</td>
                  <td className={styles.number}>{rupees(split.monthly)}</td>
                </tr>
              </tbody>
            </table>
            {split.special < 0 ? (
              <p role="alert" className={styles.problem}>
                These lines add up to more than the CTC. Lower Basic, HRA or an
                allowance.
              </p>
            ) : split.wages > split.basic + 1 ? (
              <p className={styles.problem}>
                Basic is under half of total pay. For PF, ESI and gratuity the
                law then counts {rupees(Math.round(split.wages))} as wages, not{" "}
                {rupees(split.basic)}.
              </p>
            ) : (
              <p className={styles.meta}>
                Basic is at least half of total pay, as the 50% wage rule asks.
              </p>
            )}
          </>
        )}
      </section>
    </div>
  );
}
