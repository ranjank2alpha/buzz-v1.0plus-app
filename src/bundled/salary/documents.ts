/** Fork (My Salary, design section 13): salary slips and statements as
 * PDFs, and the words and numbers they share with the pages. */
import { isTauri } from "@tauri-apps/api/core";
import { downloadNativeFile } from "../../features/messages/native-download";
import { inWords } from "./payroll";
import { createPdf, type Pdf, wrap } from "./pdf";
import type { SlipData } from "./records";

export const grouped = (amount: number) => amount.toLocaleString("en-IN");
export const rupees = (amount: number) => `₹${grouped(amount)}`;
export const monthName = (month: string) =>
  new Date(+month.slice(0, 4), +month.slice(5, 7) - 1, 1).toLocaleDateString(
    "en-IN",
    { month: "long", year: "numeric" },
  );
export const dayName = (day: string) =>
  new Date(
    +day.slice(0, 4),
    +day.slice(5, 7) - 1,
    +day.slice(8, 10),
  ).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/** What identifies a slip, in the order it shows; empty ones are left out. */
export const slipFacts = (slip: SlipData): [string, string][] =>
  (
    [
      ["Name", slip.person.name],
      ["Designation", slip.person.role],
      ["Parent or spouse", slip.person.parent],
      ["PAN", slip.person.pan],
      ["UAN", slip.person.uan],
      ["Bank account", slip.person.bank],
      ["Joined", dayName(slip.person.start)],
      ["Month", monthName(slip.month)],
      ["Date paid", dayName(slip.paidOn)],
      ["Paid days", `${slip.days.paid} of ${slip.days.total}`],
      ["Unpaid leave", slip.leave ? `${slip.leave} days` : ""],
    ] satisfies [string, string][]
  ).filter(([, value]) => value);

export const slipTitle = (slip: Pick<SlipData, "tag" | "month">) =>
  `${slip.tag === "Intern" ? "Stipend slip" : "Salary slip"}, ${monthName(slip.month)}`;
export const netInWords = (net: number) => `Rupees ${inWords(net)} only`;

const LEFT = 40;
const FOOTER = "Computer-generated. No signature needed.";
const BOTTOM = 60;

type Column = Readonly<{ title: string; width: number; number?: boolean }>;
/** Draws a table from `y`, over as many pages as it needs; returns the end. */
function table(
  pdf: Pdf,
  y: number,
  columns: readonly Column[],
  rows: readonly (readonly string[])[],
  total: readonly string[] | undefined,
  left = LEFT,
) {
  const right = left + columns.reduce((sum, { width }) => sum + width, 0);
  let at = y;
  const line = (
    cells: readonly string[],
    options: { bold?: boolean; grey?: boolean },
  ) => {
    const wrapped = columns.map((column, index) =>
      column.number
        ? [cells[index] ?? ""]
        : wrap(cells[index] ?? "", column.width - 10, 11, options.bold),
    );
    const height = Math.max(...wrapped.map((lines) => lines.length)) * 14 + 8;
    let x = left;
    columns.forEach((column, index) => {
      wrapped[index]?.forEach((value, row) => {
        pdf.text(
          value,
          column.number ? x + column.width : x,
          at + 14 + row * 14,
          { ...options, align: column.number ? "right" : "left" },
        );
      });
      x += column.width;
    });
    at += height;
  };
  const header = () => {
    line(
      columns.map(({ title }) => title),
      { grey: true },
    );
    pdf.rule(left, right, at);
  };
  const room = (height: number) => {
    if (at + height <= pdf.height - BOTTOM) return;
    pdf.addPage();
    at = 40;
    header();
  };
  header();
  for (const row of rows) {
    const lines = Math.max(
      ...columns.map((column, index) =>
        column.number
          ? 1
          : wrap(row[index] ?? "", column.width - 10, 11).length,
      ),
    );
    room(lines * 14 + 8);
    line(row, {});
    pdf.rule(left, right, at);
  }
  if (total) {
    room(24);
    pdf.rule(left, right, at, true);
    line(total, { bold: true });
  }
  return at;
}

function letterhead(pdf: Pdf, slip: SlipData, title: string, note: string) {
  const width = pdf.width - 2 * LEFT;
  let y = 52;
  const write = (value: string, size: number, bold = false) => {
    for (const line of wrap(value, width, size, bold)) {
      pdf.text(line, LEFT, y, { size, bold, grey: !bold });
      y += size + 4;
    }
  };
  write(slip.employer.name, 16, true);
  y -= 4;
  write(slip.employer.address, 11);
  y += 12;
  write(title, 13, true);
  write(note, 11);
  return y - 4;
}

function drawSlip(pdf: Pdf, slip: SlipData) {
  const width = pdf.width - 2 * LEFT;
  let y = letterhead(pdf, slip, slipTitle(slip), "Amounts in rupees");
  const facts = slipFacts(slip);
  const half = width / 2;
  for (let index = 0; index < facts.length; index += 2) {
    let lines = 1;
    for (const [side, fact] of [facts[index], facts[index + 1]].entries()) {
      if (!fact) continue;
      const x = LEFT + side * half;
      pdf.text(fact[0], x, y + 14, { grey: true });
      const value = wrap(fact[1], half - 115, 11);
      lines = Math.max(lines, value.length);
      value.forEach((text, row) => {
        pdf.text(text, x + 105, y + 14 + row * 14);
      });
    }
    y += lines * 14 + 5;
  }
  y = table(
    pdf,
    y + 12,
    [
      { title: "Earnings", width: width - 220 },
      { title: "Full month", width: 110, number: true },
      { title: "This month", width: 110, number: true },
    ],
    slip.earn.map(({ name, rate, amount }) => [
      name,
      rate == null ? "" : grouped(rate),
      grouped(amount),
    ]),
    ["Gross pay", "", grouped(slip.gross)],
  );
  y = table(
    pdf,
    y + 12,
    [
      { title: "Deductions", width: width - 110 },
      { title: "This month", width: 110, number: true },
    ],
    slip.ded.map(({ name, amount }) => [name, grouped(amount)]),
    ["Total deductions", grouped(slip.deductions)],
  );
  const after: string[] = wrap(netInWords(slip.net), width, 11);
  const { pf, esi } = slip.paidByEmployer;
  if (pf || esi)
    after.push(
      `Paid by the employer on top: ${[pf && `PF ${grouped(pf)}`, esi && `ESI ${grouped(esi)}`].filter(Boolean).join(", ")}`,
    );
  if (slip.note) after.push(...wrap(`Note: ${slip.note}`, width, 11));
  if (y + 40 + after.length * 16 > pdf.height - BOTTOM) {
    pdf.addPage();
    y = 30;
  }
  pdf.text(`Net pay: Rs ${grouped(slip.net)}`, LEFT, y + 32, {
    size: 15,
    bold: true,
  });
  after.forEach((line, index) => {
    pdf.text(line, LEFT, y + 50 + index * 16);
  });
}

/** One slip, or several with each on its own page. */
export function slipsPdf(slips: readonly SlipData[]) {
  const [first] = slips;
  const pdf = createPdf({
    title: first
      ? `${first.person.name}, ${slips.length === 1 ? slipTitle(first) : "salary slips"}`
      : "",
  });
  slips.forEach((slip, index) => {
    if (index) pdf.addPage();
    drawSlip(pdf, slip);
  });
  return pdf.build(FOOTER);
}

export type StatementTotals = Readonly<{
  gross: number;
  tds: number;
  other: number;
  net: number;
  cost: number;
}>;
export const otherDeductions = (slip: SlipData) => slip.deductions - slip.tds;
export function totals(slips: readonly SlipData[]): StatementTotals {
  const add = (of: (slip: SlipData) => number) =>
    slips.reduce((sum, slip) => sum + of(slip), 0);
  return {
    gross: add(({ gross }) => gross),
    tds: add(({ tds }) => tds),
    other: add(otherDeductions),
    net: add(({ net }) => net),
    cost: add(({ cost }) => cost),
  };
}

/** `everyone` adds the name and cost columns founders see. */
export function statementPdf(
  slips: readonly SlipData[],
  from: string,
  to: string,
  everyone: boolean,
) {
  const newest = slips[slips.length - 1];
  if (!newest) throw new Error("There is nothing in this period.");
  const title = everyone
    ? "Salary statement"
    : `Salary statement, ${newest.person.name}`;
  const pdf = createPdf({ landscape: everyone, title });
  const y = letterhead(
    pdf,
    newest,
    title,
    `${from === to ? monthName(from) : `${monthName(from)} to ${monthName(to)}`}. Amounts in rupees`,
  );
  const sum = totals(slips);
  const numbers = (values: readonly number[]) => values.map(grouped);
  const month = { title: "Month", width: 105 };
  const paid = { title: "Date paid", width: 90 };
  const money = (title: string, width: number) => ({
    title,
    width,
    number: true,
  });
  table(
    pdf,
    y + 8,
    everyone
      ? [
          { title: "Name", width: 152 },
          month,
          paid,
          money("Gross", 80),
          money("TDS", 75),
          money("Other deductions", 100),
          money("Net pay", 80),
          money("Cost to firm", 80),
        ]
      : [
          month,
          paid,
          money("Gross", 75),
          money("TDS", 65),
          money("Other deductions", 100),
          money("Net pay", 80),
        ],
    slips.map((slip) => [
      ...(everyone ? [slip.person.name] : []),
      monthName(slip.month),
      dayName(slip.paidOn),
      ...numbers([slip.gross, slip.tds, otherDeductions(slip), slip.net]),
      ...(everyone ? [grouped(slip.cost)] : []),
    ]),
    [
      "Total",
      "",
      ...(everyone ? [""] : []),
      ...numbers([sum.gross, sum.tds, sum.other, sum.net]),
      ...(everyone ? [grouped(sum.cost)] : []),
    ],
  );
  return pdf.build(FOOTER);
}

/** Saves to Downloads on the desktop, as every Buzz download does. */
export async function saveFile(file: Blob, name: string) {
  const safe = name.replace(/[\\/:*?"<>|]/g, "-");
  if (isTauri()) {
    await downloadNativeFile(file, safe);
    return;
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = safe;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
