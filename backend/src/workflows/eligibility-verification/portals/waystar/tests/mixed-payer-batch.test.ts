import test from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { readWaystarEligibilityWorkbook, routeWaystarRowsByPayer } from "../input";
import { buildWaystarOutputWorkbook } from "../output";
import type { EligibilityResult } from "../../../types";

function createMixedWorkbookBuffer(rowCount: number): Buffer {
  const payers = ["AETNA", "BCBS OF AL", "CHAMPVA", "MARPAI"];
  const rows: Array<Record<string, string>> = [];
  for (let i = 0; i < rowCount; i += 1) {
    const payer = payers[i % payers.length];
    rows.push({
      "Primary Insurance Name": payer,
      "Member ID": `MEM${String(i + 1).padStart(4, "0")}`,
      "Patient First Name": `First${i + 1}`,
      "Patient Last Name": `Last${i + 1}`,
      "Date of Birth": "01/15/1980",
    });
  }
  const sheet = XLSX.utils.json_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Sheet1");
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

test("routes 96 mixed-payer rows (AETNA, BCBS OF AL, CHAMPVA, MARPAI) and preserves originalIndex mapping", async () => {
  const buffer = createMixedWorkbookBuffer(96);
  const inputFile = {
    name: "mixed.xlsx",
    arrayBuffer: async () => buffer,
  } as unknown as File;
  const wb = XLSX.read(buffer, { type: "buffer" });
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]]);
  const routing = routeWaystarRowsByPayer(rawRows, {});

  assert.equal(routing.totalRows, 96);
  assert.equal(routing.unsupportedRows.length, 0);

  const batchByPayer = new Map(routing.batches.map((b) => [b.payerId, b]));
  assert.equal(batchByPayer.get("aetna")?.rows.length, 24);
  assert.equal(batchByPayer.get("bcbs-of-al")?.rows.length, 24);
  assert.equal(batchByPayer.get("champva")?.rows.length, 24);
  assert.equal(batchByPayer.get("marpai")?.rows.length, 24);

  const results = new Map<number, EligibilityResult>();
  for (const batch of routing.batches) {
    for (const row of batch.rows) {
      results.set(row.originalIndex, {
        payerId: batch.payerId,
        coverageStatus: "active",
        patientName: `${row.patientFirstName} ${row.patientLastName}`,
        memberId: row.memberId,
      });
    }
  }

  const inputRows = new Map(
    routing.batches.flatMap((batch) => batch.rows).map((row) => [row.originalIndex, row]),
  );
  const outputBuffer = await buildWaystarOutputWorkbook({
    inputFile,
    rows: inputRows,
    results,
    errors: new Map(),
  });
  const outWorkbook = XLSX.read(outputBuffer, { type: "buffer" });
  const outRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
    outWorkbook.Sheets[outWorkbook.SheetNames[0]],
  );

  assert.equal(outRows.length, 96);
  for (let i = 0; i < 96; i += 1) {
    assert.equal(outRows[i]["Member ID"], `MEM${String(i + 1).padStart(4, "0")}`);
    assert.equal(outRows[i]["Coverage Status"], "active");
  }
});
