/** Fork (My Salary, docs/designs/fork-ports-1.0.md section 13): salary rules
 * for India. Months are `YYYY-MM`, days `YYYY-MM-DD`, money whole rupees. */
import type {
  Adjustment,
  Line,
  Person,
  SlipData,
  Tag,
  Template,
} from "./records";

export const PF_CEILING = 25_000;
export const ESI_CEILING = 21_000;

export const daysIn = (month: string) =>
  new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
export const firstDay = (month: string) => `${month}-01`;
export const lastDay = (month: string) =>
  `${month}-${String(daysIn(month)).padStart(2, "0")}`;
export function addMonths(month: string, count: number) {
  const at = +month.slice(0, 4) * 12 + +month.slice(5, 7) - 1 + count;
  return `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}`;
}
export function monthsBetween(from: string, to: string) {
  const months: string[] = [];
  for (let at = from; at <= to && months.length < 600; at = addMonths(at, 1))
    months.push(at);
  return months;
}

export const PT_STATES = {
  none: "No professional tax",
  karnataka: "Karnataka",
  maharashtra: "Maharashtra",
  "maharashtra-women": "Maharashtra, women's slab",
  telangana: "Telangana",
  other: "Another state, fixed amount",
} as const;
export type PtState = keyof typeof PT_STATES;

export function professionalTax(
  state: PtState,
  gross: number,
  month: string,
  fixed = 0,
) {
  if (gross <= 0) return 0;
  const february = month.endsWith("-02");
  switch (state) {
    case "karnataka":
      return gross >= 25_000 ? (february ? 300 : 200) : 0;
    case "maharashtra":
      if (gross > 10_000) return february ? 300 : 200;
      return gross > 7_500 ? 175 : 0;
    case "maharashtra-women":
      return gross > 25_000 ? (february ? 300 : 200) : 0;
    case "telangana":
      return gross > 20_000 ? 200 : gross > 15_000 ? 150 : 0;
    case "other":
      return Math.round(fixed);
    default:
      return 0;
  }
}

/** "Wages" under the Code on Wages: Basic, plus what the other items exceed
 * half of the total by. */
export const codeWages = (basic: number, others: number) =>
  basic + Math.max(0, others - (basic + others) / 2);

export type Split = Readonly<{
  monthly: number;
  earn: readonly Readonly<{ name: string; rate: number }>[];
  basic: number;
  special: number;
  gross: number;
  wages: number;
  employerPf: number;
  employerEsi: number;
  gratuity: number;
  esiCovered: boolean;
}>;

const pfOn = (template: Template, wages: number) =>
  template.pf === "off"
    ? 0
    : Math.round(
        (template.pf === "ceiling" ? Math.min(wages, PF_CEILING) : wages) *
          0.12,
      );

/** One full month of an annual CTC. Special allowance takes the balance, so
 * the lines always add back to the monthly CTC. */
export function splitCtc(ctc: number, template: Template): Split {
  const monthly = Math.round(ctc / 12);
  const basic = Math.round((monthly * template.basicPercent) / 100);
  const hra = Math.round((basic * template.hraPercent) / 100);
  const gratuity = template.gratuity ? Math.round((basic * 15) / 26 / 12) : 0;
  const allowances = template.allowances.map(({ name, amount }) => ({
    name,
    rate: Math.round(amount),
  }));
  // Employer PF is part of the total, so moving money between it and the
  // special allowance leaves wages unchanged; employer ESI is not.
  const wagesWith = (esi: number) =>
    codeWages(basic, monthly - gratuity - esi - basic);
  const esiCovered = template.esi && wagesWith(0) <= ESI_CEILING;
  let employerEsi = 0;
  if (esiCovered)
    for (let pass = 0; pass < 8; pass++)
      employerEsi = Math.ceil(wagesWith(employerEsi) * 0.0325);
  const wages = wagesWith(employerEsi);
  const employerPf = pfOn(template, wages);
  const gross = monthly - gratuity - employerEsi - employerPf;
  const special =
    gross - basic - hra - allowances.reduce((sum, { rate }) => sum + rate, 0);
  return {
    monthly,
    basic,
    special,
    gross,
    wages,
    employerPf,
    employerEsi,
    gratuity,
    esiCovered,
    earn: [
      { name: "Basic", rate: basic },
      { name: "House rent allowance", rate: hra },
      ...allowances,
      { name: "Special allowance", rate: special },
    ],
  };
}

/** The tag that applies in `month`, and the month it started. */
export function tagIn(
  person: Pick<Person, "tags">,
  month: string,
): Readonly<{ tag: Tag; from: string }> | undefined {
  return person.tags
    .filter(({ from }) => from <= month)
    .reduce<{ tag: Tag; from: string } | undefined>(
      (latest, entry) =>
        !latest || entry.from >= latest.from ? entry : latest,
      undefined,
    );
}

/** The CTC (Employee) or monthly stipend (Intern) in `month`. An amount set
 * under an earlier tag never carries over. */
export function payIn(person: Pick<Person, "tags" | "pay">, month: string) {
  const tag = tagIn(person, month);
  if (!tag) return undefined;
  return person.pay
    .filter(({ from }) => from <= month && from >= tag.from)
    .reduce<{ from: string; amount: number } | undefined>(
      (latest, entry) =>
        !latest || entry.from >= latest.from ? entry : latest,
      undefined,
    )?.amount;
}

/** Days of `month` the person was employed, less unpaid leave. */
export function paidDays(
  person: Pick<Person, "start" | "exit">,
  month: string,
  leave = 0,
) {
  const total = daysIn(month);
  if (
    person.start > lastDay(month) ||
    (person.exit && person.exit < firstDay(month))
  )
    return { total, employed: 0, paid: 0 };
  const from = person.start > firstDay(month) ? +person.start.slice(8) : 1;
  const to =
    person.exit && person.exit < lastDay(month) ? +person.exit.slice(8) : total;
  const employed = to - from + 1;
  return { total, employed, paid: Math.max(0, employed - leave) };
}

const sum = (lines: readonly Line[]) =>
  lines.reduce((total, { amount }) => total + amount, 0);

export type Draft =
  | Readonly<{ ok: true; slip: Omit<SlipData, "paidOn">; warning?: string }>
  | Readonly<{ ok: false; reason: string }>;

/** What `person`'s slip for `month` would say. `lastTds` is copied when the
 * adjustment names no TDS. */
export function draftSlip(
  person: Person,
  template: Template,
  month: string,
  adjustment: Adjustment,
  lastTds: number | undefined,
): Draft {
  const refuse = (reason: string) => ({ ok: false, reason }) as const;
  const leaver = !!person.exit && person.exit < firstDay(month);
  const at = leaver && person.exit ? person.exit.slice(0, 7) : month;
  const tag = tagIn(person, at)?.tag;
  if (tag !== "Employee" && tag !== "Intern")
    return refuse("Consultants have no salary slip.");
  const pay = payIn(person, at);
  if (pay === undefined)
    return refuse(
      tag === "Employee"
        ? "Set an annual CTC in People master."
        : "Set a monthly stipend in People master.",
    );
  const typed = [
    adjustment.bonus,
    adjustment.arrears,
    adjustment.recovery,
    adjustment.tds,
  ];
  if (
    typed.some(
      (amount) =>
        amount !== undefined && !(Number.isSafeInteger(amount) && amount >= 0),
    )
  )
    return refuse("Enter whole amounts in rupees.");
  if (!(((adjustment.leave ?? 0) * 2) % 1 === 0))
    return refuse("Enter leave in full or half days.");
  const days = paidDays(person, month, adjustment.leave ?? 0);
  if ((adjustment.leave ?? 0) > days.employed)
    return refuse("Unpaid leave is more than the days employed.");
  const share = days.paid / days.total;
  const portion = (rate: number) => Math.round(rate * share);
  const split = tag === "Employee" ? splitCtc(pay, template) : undefined;
  if (split && split.special < 0)
    return refuse("The template adds up to more than this CTC.");
  const rates = split?.earn ?? [{ name: "Stipend", rate: Math.round(pay) }];
  const earn: Line[] = leaver
    ? []
    : rates.map(({ name, rate }) => ({ name, rate, amount: portion(rate) }));
  if (adjustment.bonus)
    earn.push({ name: "Bonus", rate: null, amount: adjustment.bonus });
  if (adjustment.arrears)
    earn.push({ name: "Arrears", rate: null, amount: adjustment.arrears });
  const gross = sum(earn);
  const wages = (split?.wages ?? 0) * share;
  const pf = split ? pfOn(template, wages) : 0;
  const covered = !!split?.esiCovered;
  const pt =
    split && !leaver
      ? professionalTax(person.state, gross, month, person.stateAmount)
      : 0;
  const tds = adjustment.tds ?? lastTds;
  if (tds === undefined) return refuse("Enter TDS, or 0 if there is none.");
  const ded: Line[] = [{ name: "Income tax (TDS)", amount: tds }];
  if (pf) ded.push({ name: "Provident fund", amount: pf });
  if (covered && wages)
    ded.push({ name: "ESI", amount: Math.ceil(wages * 0.0075) });
  if (pt) ded.push({ name: "Professional tax", amount: pt });
  if (adjustment.recovery)
    ded.push({ name: "Recovery", amount: adjustment.recovery });
  const deductions = sum(ded);
  if (gross === 0 && deductions === 0)
    return refuse(
      leaver ? "Add what they are owed under Adjust." : "Nothing to pay.",
    );
  if (deductions > gross) return refuse("Deductions are more than the pay.");
  if ((adjustment.arrears || adjustment.recovery) && !adjustment.note?.trim())
    return refuse("Say in the note which month the correction is for.");
  const employer = {
    pf,
    esi: covered ? Math.ceil(wages * 0.0325) : 0,
    gratuity: portion(split?.gratuity ?? 0),
  };
  return {
    ok: true,
    ...(deductions * 2 > gross
      ? { warning: "Deductions are over half of the pay, the legal limit." }
      : {}),
    slip: {
      personId: person.id,
      month,
      tag,
      person: {
        name: person.name,
        role: person.role,
        parent: person.parent,
        pan: person.pan,
        bank: person.bank,
        uan: person.uan,
        start: person.start,
      },
      employer: template.employer,
      days,
      leave: adjustment.leave ?? 0,
      earn,
      ded,
      gross,
      deductions,
      net: gross - deductions,
      tds,
      paidByEmployer: employer,
      cost: gross + employer.pf + employer.esi + employer.gratuity,
      note: adjustment.note?.trim() ?? "",
    },
  };
}

const ONES =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const SCALES = [
  [10_000_000, "crore"],
  [100_000, "lakh"],
  [1000, "thousand"],
  [100, "hundred"],
] as const;
/** A whole amount in Indian words. */
export function inWords(amount: number): string {
  if (amount < 20) return ONES[amount] ?? "";
  if (amount < 100)
    return `${TENS[Math.floor(amount / 10) - 2]}${amount % 10 ? `-${ONES[amount % 10]}` : ""}`;
  for (const [value, name] of SCALES)
    if (amount >= value) {
      const rest = amount % value;
      return `${inWords(Math.floor(amount / value))} ${name}${rest ? ` ${inWords(rest)}` : ""}`;
    }
  return "";
}
