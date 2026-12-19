import assert from "node:assert/strict";
import { describe, it } from "node:test";
import resultsPage from "./results.page.js";
import serviceDatesPage from "./service-dates.page.js";

function resultPage(headers: string[], values: string[], options: {
  cellLabels?: Record<number, string>;
  cellSpans?: Record<number, number>;
} = {}) {
  const cell = (textContent: string, label?: string, colSpan = 1) => ({
    textContent,
    colSpan,
    rowSpan: 1,
    getAttribute: (name: string) => name === "data-label" ? label ?? null : null,
    querySelector: () => null,
  });
  const cells = values.map((value, index) => cell(value, options.cellLabels?.[index], options.cellSpans?.[index]));
  const resultRow = {
    cells,
    closest: () => ({ tHead: { rows: [{ cells: headers.map((header) => cell(header)) }] } }),
  };
  const row = {
    evaluate: (read: (element: typeof resultRow, includeIdentity: boolean) => unknown, includeIdentity: boolean) =>
      Promise.resolve(read(resultRow, includeIdentity)),
    locator: (selector: string) => selector === "td"
      ? { evaluateAll: (read: (elements: typeof cells) => string[]) => Promise.resolve(read(cells)) }
      : { first: () => ({ innerText: async () => "PAID" }) },
  };
  const frame = {
    isDetached: () => false,
    locator: (selector: string) => selector === "thead th"
      ? { evaluateAll: async () => ["service date", "patient dob", ...headers] }
      : { count: async () => 1, nth: () => row },
  };
  return { frame: () => frame, locator: () => ({ waitFor: async () => {} }) };
}

describe("Charm Availity result service dates", () => {
  for (const [tab, readRows] of [
    ["HIPAA Standard", resultsPage.getResultRows],
    ["Service Dates", serviceDatesPage.readServiceDateResultRows],
  ] as const) {
    it(`reads service_date from the result row's own table on ${tab}`, async () => {
      const page = resultPage(["Patient DOB", "service_date", "Billed Amount"], ["01/01/1980", "7/21/2026", "$100.00"]);
      const [row] = await readRows(page, "charm");
      assert.equal(row.serviceDate, "07/21/2026");
    });

    it(`leaves the service date blank when ${tab} only returned DOB and finalized date`, async () => {
      const page = resultPage(["Patient DOB", "Finalized Date"], ["01/01/1980", "07/22/2026"]);
      const [row] = await readRows(page, "charm");
      assert.equal(row.serviceDate, "");
    });

    it(`reads an ISO service date from a labeled ${tab} cell without aligned headers`, async () => {
      const page = resultPage(["Claim Summary"], ["01/01/1980", "2026-07-21", "--"], {
        cellLabels: { 0: "Patient DOB", 1: "Service_Date" },
      });
      const [row] = await readRows(page, "charm");
      assert.equal(row.serviceDate, "07/21/2026");
    });

    it(`reads the Service Dates column after a merged ${tab} cell`, async () => {
      const page = resultPage(
        ["Patient Name", "Patient DOB", "Service Dates", "Billed Amount"],
        ["Patient summary including 01/01/1980", "7/21/2026", "--"],
        { cellSpans: { 0: 2 } },
      );
      const [row] = await readRows(page, "charm");
      assert.equal(row.serviceDate, "07/21/2026");
    });

    it(`reads DOB, patient name, and service date from separate ${tab} columns`, async () => {
      const page = resultPage(
        ["Patient Name", "Patient DOB", "Service Dates", "Billed Amount"],
        ["Patient, Synthetic", "1980-01-01", "7/21/2026", "--"],
      );
      const [row] = await readRows(page, "charm", true);
      assert.equal(row.patientName, "Patient, Synthetic");
      assert.equal(row.patientDob, "01/01/1980");
      assert.equal(row.serviceDate, "07/21/2026");
    });
  }
});
