import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import * as XLSX from "xlsx";
import { getApexAvailityPayer } from "../apex";
import { APEX_OUTPUT_HEADERS, buildApexNotes, styleApexOutputHeaders } from "../apex-output";
import { apexNetworkStatus, emptyApexResult, readApexDates, readApexTermedDate } from "../apex-result";
import { findAvailityEligibilityCredentialsForPayer, readAvailityEligibilityCredentialProfiles } from "../credentials";
import { readAvailityEligibilityInputRouting } from "../input-routing";
import { createApexAvailityEligibilityRunner, createAvailityEligibilityRunner } from "../scraper";

function workbookFile(rows: Record<string, string>[]): File {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows), "Input");
  return new File([new Uint8Array(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }))], "input.xlsx");
}

test("Apex routes only its supported payers with their original positions", async () => {
  const input = workbookFile([
    { Project: "Apex", Payer: "Aetna" },
    { Project: "Minimax", Payer: "Humana" },
    {},
    { Project: "Apex", Payer: "BCBS" },
    { Project: "Apex", Payer: "Humana" },
    { Project: "Apex", Payer: "Blue Cross Anthem" },
    { Project: "Apex", Payer: "ANTHEM - CA" },
    { Project: "Apex", Payer: "Health Net" },
    { Project: "Apex", Payer: "Healthnet" },
  ]);
  const result = await readAvailityEligibilityInputRouting(input, true);
  assert.deepEqual(result.batches.map((batch) => [batch.payerId, batch.originalRowNumbers]), [
    ["aetna-medicare", [2]], ["humana", [6]], ["anthem-ca", [7, 8]], ["health-net", [9, 10]],
  ]);
  assert.deepEqual(result.skippedRows.map((row) => row.rowNumber), [3, 5]);
  const legacy = await readAvailityEligibilityInputRouting(input);
  assert.equal(legacy.batches.some((batch) => batch.payerId === "anthem-ca"), false);
  assert.deepEqual(legacy.skippedRows.map((row) => row.payerName), ["ANTHEM - CA", "Health Net", "Healthnet"]);
});

test("Apex Anthem selects its payer-specific login row by portal label", async () => {
  const login = { Project: "Apex", Portal: "Availity", Link: "https://example.test", Password: "fixture", "Secret Key": "fixture" };
  const profiles = await readAvailityEligibilityCredentialProfiles(workbookFile([
    { ...login, Payer: "Humana", Username: "humana-fixture" },
    { ...login, Payer: "ANTHEM - CA", Username: "anthem-fixture" },
  ]), "apex");
  const payer = getApexAvailityPayer("anthem-ca");
  assert.equal(payer.name, "Blue Cross Anthem");
  assert.equal(findAvailityEligibilityCredentialsForPayer(profiles, payer.id, payer.name)?.username, "anthem-fixture");
});

test("Apex Health Net uses an Apex Availity payer-specific login row", async () => {
  const login = { Project: "Apex", Portal: "Availity", Link: "https://example.test", Password: "fixture", "Secret Key": "fixture" };
  const profiles = await readAvailityEligibilityCredentialProfiles(workbookFile([
    { ...login, Payer: "Humana", Username: "humana-fixture" },
    { ...login, Payer: "Healthnet", Username: "healthnet-fixture" },
  ]), "apex");
  const payer = getApexAvailityPayer("health-net");
  assert.equal(payer.name, "Health Net");
  assert.equal(findAvailityEligibilityCredentialsForPayer(profiles, payer.id, payer.name)?.username, "healthnet-fixture");
});

test("Apex uses its own portal and login workbook rows", async () => {
  const login = { Portal: "Availity", Link: "https://example.test", Password: "fixture", "Secret Key": "fixture" };
  const credentials = workbookFile([
    { ...login, Project: "TPM", Username: "minimax-fixture" },
    { ...login, Project: "Apex", Username: "apex-fixture" },
  ]);
  assert.deepEqual((await readAvailityEligibilityCredentialProfiles(credentials, "apex")).map((profile) => profile.username), ["apex-fixture"]);
  const form = new FormData();
  form.set("projectId", "apex");
  form.set("inputFile", workbookFile([{ Payer: "Aetna" }]));
  form.set("credentialFile", credentials);
  const runner = createApexAvailityEligibilityRunner();
  assert.equal(runner.portalId, "apex-availity");
  assert.equal(runner.validateInput(form).projectId, "apex");
  assert.throws(() => createAvailityEligibilityRunner().validateInput(form));
});

test("Apex result fields use explicit network and termination values", () => {
  assert.deepEqual(Object.keys(emptyApexResult), ["Coverage Status", "Eff Date", "Termed date",
    "Relationship to Subscriber", "Plan Type", "In Network / Out of Network"]);
  assert.equal(apexNetworkStatus("In-Network"), "In Network");
  assert.equal(apexNetworkStatus("Out of Network"), "Out of Network");
  assert.equal(apexNetworkStatus("All Networks"), "");
  assert.equal(readApexTermedDate("Plan End Date: 12/31/2026"), "12/31/2026");
  assert.equal(readApexTermedDate("Premium Paid-to-Date End Date: 12/31/2026"), "");
});

test("Apex takes both dates from the Plan Date range when eligibility dates are absent", () => {
  assert.deepEqual(readApexDates("Plan Date:\nJan 1, 2025 - Dec 31, 9999"), {
    effectiveDate: "Jan 1, 2025", endDate: "Dec 31, 9999",
  });
});

test("Apex prefers Eligibility Begin and End Dates when the portal shows them", () => {
  assert.deepEqual(readApexDates(`Plan Date: Jan 1, 2025 - Dec 31, 9999
Eligibility Begin Date: Sep 1, 2025
Eligibility End Date: Nov 30, 2026`), {
    effectiveDate: "Sep 1, 2025", endDate: "Nov 30, 2026",
  });
});

test("Apex Notes uses the fetched fields and stays blank for failed rows", () => {
  const result = {
    "Coverage Status": "Active", "Eff Date": "Sep 1, 2025", "Termed date": "Dec 31, 9999",
    "Relationship to Subscriber": "Self", "Plan Type": "HMO", "In Network / Out of Network": "In Network",
  };
  assert.equal(buildApexNotes(result, "ANTHEM - CA"),
    "The patient's insurance coverage with Blue Cross Anthem is Active, effective from Sep 1, 2025, with a termination date of Dec 31, 9999. The relationship to the subscriber is Self, under the HMO plan. The network status is In Network.");
  assert.equal(buildApexNotes({ ...result, Error: "Subscriber not found" }, "ANTHEM - CA"), "");
  assert.match(buildApexNotes(result, "Healthnet"), /coverage with Health Net is Active/);
});

test("Apex colors only fetched output headers blue", async () => {
  const source = XLSX.utils.book_new();
  const row = { Payer: "Humana", "Patient ID": "sample", ...Object.fromEntries(APEX_OUTPUT_HEADERS.map((header) => [header, ""])) };
  XLSX.utils.book_append_sheet(source, XLSX.utils.json_to_sheet([row]), "Eligibility Output");
  const styled = await styleApexOutputHeaders(XLSX.write(source, { type: "buffer", bookType: "xlsx" }) as Buffer);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(styled).buffer);
  const header = workbook.worksheets[0].getRow(1);
  assert.equal(header.getCell(1).fill?.type, undefined);
  assert.equal(header.getCell(2).fill?.type, undefined);
  for (let column = 3; column <= header.cellCount; column += 1) {
    const fill = header.getCell(column).fill;
    assert.equal(fill?.type, "pattern");
    if (fill?.type === "pattern") assert.equal(fill.fgColor?.argb, "FF1565C0");
    assert.equal(header.getCell(column).font?.color?.argb, "FFFFFFFF");
  }
});
