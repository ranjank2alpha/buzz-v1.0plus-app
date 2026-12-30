import { expect, it } from "vitest";
import {
  codeWages,
  draftSlip,
  inWords,
  paidDays,
  payIn,
  professionalTax,
  splitCtc,
} from "./payroll";
import { type Person, personProblem, TEMPLATE_V0 } from "./records";

const person: Person = {
  id: "p",
  pubkey: "e".repeat(64),
  name: "Asha",
  role: "",
  start: "2027-01-11",
  tags: [{ tag: "Employee", from: "2027-01" }],
  pay: [{ from: "2027-01", amount: 1_800_000 }],
  state: "karnataka",
  parent: "",
  pan: "",
  bank: "",
  uan: "",
};
const template = { ...TEMPLATE_V0, employer: { name: "K", address: "B" } };

it("always adds back to the monthly CTC", () => {
  for (const ctc of [240_000, 361_111, 600_000, 1_800_000, 7_777_777])
    for (const pf of ["off", "ceiling", "actual"] as const)
      for (const esi of [false, true])
        for (const gratuity of [false, true])
          for (const basicPercent of [30, 50, 65]) {
            const rules = { ...template, pf, esi, gratuity, basicPercent };
            const split = splitCtc(ctc, rules);
            const lines = split.earn.reduce((sum, { rate }) => sum + rate, 0);
            expect(lines).toBe(split.gross);
            expect(
              split.gross +
                split.employerPf +
                split.employerEsi +
                split.gratuity,
            ).toBe(Math.round(ctc / 12));
            expect(split.wages).toBeCloseTo(
              codeWages(
                split.basic,
                split.gross - split.basic + split.employerPf,
              ),
              5,
            );
          }
});

it("counts wages as the design's example does", () => {
  const split = splitCtc(1_800_000, {
    ...template,
    pf: "ceiling",
    basicPercent: 35,
  });
  expect(split).toMatchObject({
    basic: 52_500,
    employerPf: 3_000,
    wages: 75_000,
  });
});

it("pays a joiner by calendar days", () => {
  const draft = draftSlip(person, template, "2027-01", { tds: 0 }, undefined);
  expect(draft).toMatchObject({
    ok: true,
    slip: { days: { total: 31, employed: 21, paid: 21 } },
  });
  if (!draft.ok) throw new Error(draft.reason);
  expect(draft.slip.earn[0]).toEqual({
    name: "Basic",
    rate: 75_000,
    amount: Math.round((75_000 * 21) / 31),
  });
  expect(draft.slip.net).toBe(draft.slip.gross - 200);
  expect(
    paidDays({ start: "2026-01-01", exit: "2027-01-15" }, "2027-01").paid,
  ).toBe(15);
  expect(paidDays({ start: "2026-01-01" }, "2027-02", 1.5).paid).toBe(26.5);
});

it("copies last month's TDS, takes a changed one, and asks for the first", () => {
  const tds = (typed: number | undefined, last: number | undefined) => {
    const draft = draftSlip(person, template, "2027-02", { tds: typed }, last);
    return draft.ok ? draft.slip.tds : draft.reason;
  };
  expect(tds(undefined, 12_000)).toBe(12_000);
  expect(tds(9_000, 12_000)).toBe(9_000);
  expect(tds(0, 12_000)).toBe(0);
  expect(tds(undefined, undefined)).toBe("Enter TDS, or 0 if there is none.");
});

it("gives an intern one line and no professional tax, and never reads a stipend as a CTC", () => {
  const moved: Person = {
    ...person,
    start: "2026-11-13",
    tags: [
      { tag: "Intern", from: "2026-11" },
      { tag: "Employee", from: "2027-01" },
    ],
    pay: [{ from: "2026-11", amount: 30_000 }],
  };
  const draft = draftSlip(moved, template, "2026-12", { tds: 0 }, undefined);
  expect(draft).toMatchObject({
    ok: true,
    slip: {
      earn: [{ name: "Stipend", amount: 30_000 }],
      ded: [{ amount: 0 }],
      net: 30_000,
    },
  });
  expect(payIn(moved, "2027-01")).toBeUndefined();
  expect(draftSlip(moved, template, "2027-01", { tds: 0 }, 0)).toEqual({
    ok: false,
    reason: "Set an annual CTC in People master.",
  });
});

it("pays someone who has left only what is added, with a note", () => {
  const left = { ...person, start: "2026-04-01", exit: "2026-12-15" };
  const tags = [{ tag: "Employee" as const, from: "2026-04" }];
  const pay = [{ from: "2026-04", amount: 1_200_000 }];
  const gone = { ...left, tags, pay };
  const run = (adjustment: object) =>
    draftSlip(gone, template, "2027-01", { tds: 0, ...adjustment }, undefined);
  expect(run({})).toMatchObject({ ok: false });
  expect(run({ arrears: 5_000 })).toMatchObject({ ok: false });
  expect(run({ arrears: 5_000, note: "December leave" })).toMatchObject({
    ok: true,
    slip: { gross: 5_000, net: 5_000, days: { paid: 0 } },
  });
});

it("refuses pay below zero and warns past half", () => {
  const run = (recovery: number) =>
    draftSlip(
      person,
      template,
      "2027-02",
      { tds: 0, recovery, note: "Advance" },
      undefined,
    );
  expect(run(200_000)).toMatchObject({ ok: false });
  expect(run(100_000)).toHaveProperty("warning");
  expect(run(1_000)).not.toHaveProperty("warning");
});

it("knows each state's professional tax", () => {
  expect(professionalTax("karnataka", 24_999, "2027-01")).toBe(0);
  expect(professionalTax("karnataka", 25_000, "2027-02")).toBe(300);
  expect(professionalTax("maharashtra", 9_000, "2027-01")).toBe(175);
  expect(professionalTax("maharashtra-women", 25_000, "2027-01")).toBe(0);
  expect(professionalTax("maharashtra-women", 25_001, "2027-02")).toBe(300);
  expect(professionalTax("telangana", 20_001, "2027-02")).toBe(200);
  expect(professionalTax("other", 50_000, "2027-02", 208)).toBe(208);
});

it("writes amounts in words", () => {
  expect(inWords(1_37_233)).toBe(
    "one lakh thirty-seven thousand two hundred thirty-three",
  );
  expect(inWords(0)).toBe("zero");
  expect(inWords(20)).toBe("twenty");
});

it("checks a person before saving", () => {
  expect(personProblem(person, [])).toBeUndefined();
  expect(personProblem(person, [{ ...person, id: "q" }])).toMatch(/already/);
  expect(personProblem({ ...person, start: "2027-02-01" }, [])).toMatch(/tag/);
  expect(personProblem({ ...person, exit: "2026-01-01" }, [])).toMatch(/exit/);
});

it("refuses anything but whole amounts", () => {
  for (const bad of [Number.NaN, 5000.5, -1])
    for (const field of ["tds", "bonus", "arrears", "recovery"])
      expect(
        draftSlip(
          person,
          template,
          "2027-02",
          { tds: 0, note: "n", [field]: bad },
          0,
        ),
      ).toMatchObject({ ok: false });
  expect(
    draftSlip(person, template, "2027-02", { tds: 0, leave: 0.3 }, 0),
  ).toMatchObject({ ok: false });
  expect(personProblem({ ...person, state: "other" }, [])).toMatch(/tax/);
  expect(
    personProblem({ ...person, state: "other", stateAmount: 208 }, []),
  ).toBeUndefined();
});
