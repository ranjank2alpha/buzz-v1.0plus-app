import { expect, it } from "vitest";
import { slipsPdf, statementPdf, totals } from "./documents";
import { confirmUnchanged, lastTds, payRows, slipsToPay } from "./pay";
import { draftSlip } from "./payroll";
import { textWidth, wrap } from "./pdf";
import { type Person, type SlipData, slipKey, TEMPLATE_V0 } from "./records";

const person: Person = {
  id: "p1",
  pubkey: "e".repeat(64),
  name: "Asha Rao (Engineer)",
  role: "Designer",
  start: "2026-04-01",
  tags: [{ tag: "Employee", from: "2026-04" }],
  pay: [{ from: "2026-04", amount: 1_800_000 }],
  state: "karnataka",
  parent: "S. Rao",
  pan: "ABCDE1234F",
  bank: "000000000000",
  uan: "",
};
const template = {
  ...TEMPLATE_V0,
  employer: { name: "K2alpha.ai LLP", address: "12 Sample Road, Bengaluru" },
};
function made(month: string, who = person, tds = 12_567): SlipData {
  const draft = draftSlip(who, template, month, { tds }, undefined);
  if (!draft.ok) throw new Error(draft.reason);
  return { ...draft.slip, paidOn: `${month}-28` };
}
const held = (...slips: SlipData[]) =>
  new Map(
    slips.map((data) => [
      slipKey(data.personId, data.month),
      { data, state: "sent" as const },
    ]),
  );

it("writes a readable PDF whose offsets are right", async () => {
  const bytes = new Uint8Array(await slipsPdf([made("2026-12")]).arrayBuffer());
  const body = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  expect(body).toContain("(Asha Rao \\(Engineer\\))");
  expect(body).toContain("(Net pay: Rs 1,37,233)");
  expect(body).toContain("(Page 1 of 1)");
  const start = Number(/startxref\n(\d+)/.exec(body)?.[1]);
  expect(body.slice(start, start + 4)).toBe("xref");
  const offsets = [...body.slice(start).matchAll(/^(\d{10}) 00000 n/gm)];
  offsets.forEach((match, index) => {
    expect(body.slice(Number(match[1])).startsWith(`${index + 1} 0 obj`)).toBe(
      true,
    );
  });
});

it("runs a long statement over pages and totals it", async () => {
  const slips = Array.from({ length: 60 }, () => made("2026-12"));
  const body = await statementPdf(slips, "2026-12", "2026-12", true).text();
  expect(body).toContain("(Page 4 of 4)");
  expect(body).toContain("(90,00,000)");
  expect(totals(slips)).toMatchObject({ gross: 9_000_000, tds: 754_020 });
});

it("wraps by width and never loses a character", () => {
  const lines = wrap("one two threefourfivesixseveneight nine", 60, 11);
  expect(lines.every((line) => textWidth(line, 11) <= 60)).toBe(true);
  expect(lines.join("").replaceAll(" ", "")).toBe(
    "onetwothreefourfivesixseveneightnine",
  );
});

it("lists who is due, locks who is paid and copies TDS", () => {
  const consultant: Person = {
    ...person,
    id: "p2",
    tags: [{ tag: "Consultant", from: "2026-04" }],
  };
  const left: Person = { ...person, id: "p3", exit: "2026-11-30" };
  const later: Person = { ...person, id: "p4", start: "2027-01-11" };
  const snapshot = {
    people: [person, consultant, left, later],
    template,
    slips: held(made("2026-10", person, 5_000), made("2026-11")),
    lost: new Set<string>(),
  };
  const rows = payRows(snapshot, "2026-12", {}, "2026-12-31");
  expect(rows.map(({ personId }) => personId)).toEqual(["p1"]);
  expect(lastTds(snapshot.slips, person, "2026-12")).toBe(12_567);
  expect(rows[0]?.draft).toMatchObject({ ok: true, slip: { tds: 12_567 } });
  const [slip] = slipsToPay(rows, "2026-12-31");
  expect(slip).toMatchObject({ net: 137_233, paidOn: "2026-12-31" });
  expect(() => slipsToPay(rows, "2026-12-30")).toThrow("future");
  for (const [paidOn, message] of [
    ["", "enter the date"],
    ["0202-06-30", "before the month"],
  ] as const)
    expect(() =>
      slipsToPay(payRows(snapshot, "2026-12", {}, paidOn), "2026-12-31"),
    ).toThrow(message);
  expect(() => confirmUnchanged([made("2026-12")], [])).toThrow("changed");
  // Paid months are shown from the slip, never worked out again.
  const paid = payRows(snapshot, "2026-11", {}, "2026-12-31");
  expect(paid.find(({ personId }) => personId === "p1")?.draft).toBeUndefined();
  expect(slipsToPay(paid.slice(0, 1), "2026-12-31")).toEqual([]);
  // Someone who has left appears once added.
  const added = payRows(
    snapshot,
    "2026-12",
    { "p3:2026-12": { adjustment: { bonus: 10_000, tds: 0 } } },
    "2026-12-31",
  );
  expect(added.find(({ personId }) => personId === "p3")).toMatchObject({
    leaver: true,
    draft: { ok: true, slip: { net: 10_000 } },
  });
});
