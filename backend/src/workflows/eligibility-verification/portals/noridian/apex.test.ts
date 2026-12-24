import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import { errors, type Page } from "playwright-core";
import { getEligibilityPortal, getEligibilityPortalsForProject } from "@/frontend/src/workflows/eligibility-verification/registry";
import { getEligibilityRunner } from "../../registry";
import { extractApexNoridianResult, formatApexNoridianDob, getApexNoridianInputRows, openApexNoridianPortalHome, readApexNoridianInquiry, submitApexNoridianLookup, waitForApexNoridianProviderReady } from "./apex";
import { readApexNoridianCredentials } from "./apex-credentials";
import { APEX_NORIDIAN_OUTPUT_HEADERS, parseApexNoridianResult, readApexNoridianTransactionId } from "./apex-result";

test("Apex Noridian waits for the automatically populated Program and cleared provider validation", async () => {
  function fixture(clears: boolean) {
    let elapsed = 0;
    const program = {
      filter() { return this; },
      first() { return this; },
      async isVisible() { return true; },
      async inputValue() { return elapsed < 2 ? "Please select" : "MEDB"; },
    };
    const page = {
      getByLabel: () => program,
      locator(selector: string) { return selector.includes("Please Type or Select") ? { count: async () => 0 } : program; },
      getByText(pattern: RegExp) {
        assert.match("A Medicare Program must be selected", pattern);
        return {
          filter() { return this; },
          first() { return this; },
          async isVisible() { return !clears || elapsed === 2 || elapsed === 5; },
        };
      },
      async waitForTimeout(ms: number) { assert.equal(ms, 1000); elapsed += 1; },
    } as unknown as Page;
    return { page, elapsed: () => elapsed };
  }

  const ready = fixture(true);
  await waitForApexNoridianProviderReady(ready.page);
  assert.equal(ready.elapsed(), 11);

  const invalid = fixture(false);
  await assert.rejects(waitForApexNoridianProviderReady(invalid.page), /did not finish populating Program and validating the provider selection/);
  assert.equal(invalid.elapsed(), 60);
});

test("Apex Noridian retries the authenticated portal redirect after a network change", async () => {
  const networkChange = new Error("page.goto: net::ERR_NETWORK_CHANGED");
  function fixture(failures: Error[], redirects = false) {
    const requests: string[] = [];
    const delays: number[] = [];
    const page = {
      getByText() {
        return {
          first() { return this; },
          async isVisible() { return false; },
          async waitFor() {
            if (!redirects) throw new errors.TimeoutError("Portal menu not ready");
          },
        };
      },
      async goto(url: string) {
        requests.push(url);
        const failure = failures[requests.length - 1];
        if (failure) throw failure;
      },
      async waitForTimeout(delay: number) { delays.push(delay); },
    } as unknown as Page;
    return { page, requests, delays };
  }

  const recovered = fixture([networkChange]);
  const retries: number[] = [];
  await openApexNoridianPortalHome(recovered.page, async (attempt) => { retries.push(attempt); });
  assert.deepEqual(recovered.requests, Array(2).fill("https://www.noridianmedicareportal.com/group/end-user"));
  assert.deepEqual(retries, [2]);
  assert.deepEqual(recovered.delays, [1000]);

  const redirected = fixture([networkChange], true);
  await openApexNoridianPortalHome(redirected.page, async () => assert.fail("The portal opened during the wait"));
  assert.equal(redirected.requests.length, 1);

  const disconnected = fixture(Array(3).fill(networkChange));
  await assert.rejects(openApexNoridianPortalHome(disconnected.page, async () => {}), /could not load after three attempts/);
  assert.equal(disconnected.requests.length, 3);
});

test("Apex Noridian skips blank Excel rows and preserves the worksheet numbers of incomplete rows", async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Input");
  sheet.addRows([
    ["Patient Name", "Subscriber No"],
    ["casey,morgan", "1XX2XX3XX44"],
    ["lee,sam", "2XX2XX3XX44"],
  ]);
  sheet.getCell("A4").numFmt = "@";
  sheet.getCell("B4").value = "   ";
  sheet.getCell("B6").value = { formula: '=""', result: "" };
  const reloaded = new ExcelJS.Workbook();
  await reloaded.xlsx.load(await workbook.xlsx.writeBuffer());
  const input = reloaded.worksheets[0];
  assert.deepEqual(getApexNoridianInputRows(input), [2, 3]);
  input.getCell("B7").value = "3XX2XX3XX44";
  assert.deepEqual(getApexNoridianInputRows(input), [2, 3, 7]);
});

test("Apex and MedRevenu share the Noridian route and select the workflow by project ID", () => {
  assert.deepEqual(getEligibilityPortalsForProject("apex").map(({ id }) => id), ["apex-availity", "noridian"]);
  assert.deepEqual(getEligibilityPortal("noridian")?.projects, ["medrevenue", "apex"]);
  assert.equal(getEligibilityPortal("apex-noridian"), null);
  assert.throws(() => getEligibilityRunner("apex-noridian"));
  const runner = getEligibilityRunner("noridian");
  assert.equal(runner.portalId, "noridian");
  assert.equal(runner.name, "Noridian Eligibility Verification");

  const form = new FormData();
  form.set("inputFile", new File(["input"], "input.xlsx"));
  form.set("credentialFile", new File(["credentials"], "credentials.xlsx"));
  form.set("projectId", "medrevenue");
  assert.equal((runner.validateInput(form) as { projectId: string }).projectId, "medrevenue");
  form.set("projectId", "apex");
  assert.equal((runner.validateInput(form) as { projectId: string }).projectId, "apex");
  form.set("projectId", "minimax");
  assert.throws(() => runner.validateInput(form), /only for the MedRevenue project/);
});

test("the Apex login workbook selects the Noridian row for Apex", async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Login").addRows([
    ["Project", "Portal", "Username", "Password"],
    ["MedRevenu", "Noridian", "medrevenu-fixture", "fixture"],
    ["Apex", "Availity", "availity-fixture", "fixture"],
    ["Apex", "Noridian", "apex-noridian-fixture", "fixture"],
  ]);
  const file = new File([new Uint8Array(await workbook.xlsx.writeBuffer())], "login.xlsx");
  assert.equal((await readApexNoridianCredentials(file)).username, "apex-noridian-fixture");
});

test("Apex Noridian submits first-name-first and swaps the names only after a failed lookup", async () => {
  function mockLookup(responses: string[], dobType?: string, masked = false, clearNameOnDobBlur = false, resetProviderOnMismatch = false) {
    const submissions: Record<string, string>[] = [];
    const fields: Record<string, string> = {};
    let response = "";
    let elapsed = 0;
    let lastNameEntry = 0;
    const provider = ["tax-id", "npi", "ptan"];
    let selectedProviderIndex = 0;
    const restored: number[] = [];

    function locator(visible: () => boolean) {
      return {
        first() { return this; },
        filter() { return this; },
        async isVisible() { return visible(); },
        or(other: { isVisible: () => Promise<boolean> }) {
          return {
            first() { return this; },
            async waitFor() {
              if (!visible() && !await other.isVisible()) throw new errors.TimeoutError("No lookup response");
            },
          };
        },
        async waitFor(options?: { state?: "visible" | "hidden" }) {
          if (visible() === (options?.state === "hidden")) throw new errors.TimeoutError("No lookup response");
        },
      };
    }
    const page = {
      getByText(pattern: RegExp) {
        const matches = () => pattern.test(response);
        return {
          ...locator(matches),
          locator() {
            return {
              locator() {
                return {
                  ...locator(matches),
                  async click() { response = ""; },
                };
              },
            };
          },
        };
      },
      getByLabel(pattern: RegExp) {
        if (pattern.test("Program")) {
          return { ...locator(() => true), async inputValue() { return elapsed - lastNameEntry >= 3 ? "MEDB" : ""; } };
        }
        return {
          ...locator(() => Boolean(dobType)),
          async getAttribute() { return dobType; },
          async fill(value: string) { fields.dob = masked ? "" : value; },
          async press(key: string) {
            if (key === "Tab" && clearNameOnDobBlur) fields["#firstName"] = "";
          },
          async isEditable() { return true; },
          async pressSequentially(value: string) { fields.dob = value; },
          async inputValue() { return fields.dob; },
        };
      },
      async waitForTimeout(ms: number) { assert.equal(ms, 1000); elapsed += 1; },
      locator(selector: string) {
        if (resetProviderOnMismatch && selector.includes("Please Type or Select")) {
          return {
            async count() { return 3; },
            nth(index: number) {
              return { async inputValue() { return provider[index]; }, async scrollIntoViewIfNeeded() {} };
            },
          };
        }
        if (resetProviderOnMismatch && selector === "span.combo-icon") {
          return { nth: (index: number) => ({ async click() { selectedProviderIndex = index; } }) };
        }
        if (resetProviderOnMismatch && selector.includes(".ui-autocomplete")) {
          return {
            filter() { return this; },
            first() { return this; },
            async click() {
              provider[selectedProviderIndex] = ["tax-id", "npi", "ptan"][selectedProviderIndex];
              restored.push(selectedProviderIndex);
            },
          };
        }
        return {
          ...locator(() => selector === "#hicn" || response === "Eligibility result"),
          async count() { return 0; },
          async fill(value: string) {
            fields[selector] = value;
            if (selector === "#lastName") lastNameEntry = elapsed;
          },
          async inputValue() { return fields[selector]; },
          async click() {
            assert.equal(selector, "#btnSubmit");
            assert.ok(elapsed - lastNameEntry >= 8, "Wait for Program to populate and remain stable before submitting");
            submissions.push({ ...fields });
            response = responses[submissions.length - 1] ?? "";
            if (resetProviderOnMismatch && response !== "Eligibility result") provider.fill("");
          },
        };
      },
    } as unknown as Page;
    return { page, submissions, restored };
  }

  const preferred = { "#hicn": "1XX2XX3XX44", "#firstName": "casey", "#lastName": "morgan" };
  const reversed = { ...preferred, "#firstName": "morgan", "#lastName": "casey" };
  const accepted = mockLookup(["Eligibility result"]);
  await submitApexNoridianLookup(accepted.page, "  casey  ,  morgan  ", ` \t${preferred["#hicn"]} \u00a0`, async () => assert.fail("Unexpected retry"));
  assert.deepEqual(accepted.submissions, [preferred]);

  const retried = mockLookup(["Error: The beneficiary first name or last name entered does not match our records.", "Eligibility result"], "text");
  await submitApexNoridianLookup(retried.page, "  casey , morgan , r  ", `  ${preferred["#hicn"]}  `, async () => {}, "03/23/1984");
  assert.deepEqual(retried.submissions, [{ ...preferred, dob: "03/23/1984" }, { ...reversed, dob: "03/23/1984" }]);

  const providerReset = mockLookup(["Beneficiary not found", "Eligibility result"], "text", false, false, true);
  await submitApexNoridianLookup(providerReset.page, "casey,morgan", preferred["#hicn"], async () => {}, "03/23/1984");
  assert.deepEqual(providerReset.restored, [0, 1, 2]);
  assert.equal(providerReset.submissions.length, 2);

  const nativeDate = mockLookup(["Eligibility result"], "date");
  await submitApexNoridianLookup(nativeDate.page, "casey,morgan, R.", preferred["#hicn"], async () => {}, "03/23/1984");
  assert.deepEqual(nativeDate.submissions, [{ ...preferred, dob: "1984-03-23" }]);

  const maskedDate = mockLookup(["Eligibility result"], "text", true);
  await submitApexNoridianLookup(maskedDate.page, "casey,morgan", preferred["#hicn"], async () => {}, "07/23/1984");
  assert.deepEqual(maskedDate.submissions, [{ ...preferred, dob: "07/23/1984" }]);

  const compoundName = mockLookup(["Eligibility result"]);
  await submitApexNoridianLookup(compoundName.page, "casey anne,de la cruz", preferred["#hicn"], async () => assert.fail("Unexpected retry"));
  assert.deepEqual(compoundName.submissions, [{ ...preferred, "#firstName": "casey anne", "#lastName": "de la cruz" }]);

  const altered = mockLookup(["Eligibility result"], "text", false, true);
  await assert.rejects(
    submitApexNoridianLookup(altered.page, "casey,morgan", preferred["#hicn"], async () => {}, "03/23/1984"),
    /changed the Medicare number or patient name/,
  );
  assert.deepEqual(altered.submissions, []);

  const rejected = mockLookup(["", "Beneficiary not found"]);
  await assert.rejects(
    submitApexNoridianLookup(rejected.page, "casey,morgan", preferred["#hicn"], async () => {}),
    /beneficiary mismatch after trying both patient-name orders/,
  );
  assert.deepEqual(rejected.submissions, [preferred, reversed]);

  const dobRetry = mockLookup(["Beneficiary not found", "Beneficiary not found", "Beneficiary not found", "Eligibility result"], "text");
  const strategies: string[] = [];
  await submitApexNoridianLookup(dobRetry.page, "casey,morgan", preferred["#hicn"],
    async (strategy) => { strategies.push(strategy); }, "03/23/1984");
  assert.deepEqual(strategies, ["swapped", "dob"]);
  assert.deepEqual(dobRetry.submissions, [
    { ...preferred, dob: "03/23/1984" },
    { ...reversed, dob: "03/23/1984" },
    { ...preferred, "#firstName": "", dob: "03/23/1984" },
    { ...reversed, "#firstName": "", dob: "03/23/1984" },
  ]);

  const timeouts = mockLookup(["", ""], "text");
  await assert.rejects(submitApexNoridianLookup(timeouts.page, "casey,morgan", preferred["#hicn"], async () => {}, "03/23/1984"),
    /did not return eligibility results/);
  assert.equal(timeouts.submissions.length, 2);
});

test("Apex Noridian normalizes worksheet birth dates without echoing invalid input", () => {
  assert.equal(formatApexNoridianDob(new Date("1984-03-23T00:00:00Z")), "03/23/1984");
  assert.equal(formatApexNoridianDob("1984-03-23"), "03/23/1984");
  assert.equal(formatApexNoridianDob(""), "");
  assert.throws(() => formatApexNoridianDob("02/30/1984"), /^Error: Patient DOB must be a valid date\. Use MM\/DD\/YYYY or YYYY-MM-DD\.$/);
});

test("the result uses the first Part B deductible benefit period for the workbook dates", () => {
  const transactionId = readApexNoridianTransactionId("Medicare Number: 1XX2XX3XX44\nTransaction ID:\n000AB-1234\nEligibility", "1XX2XX3XX44");
  const benefits = { "HMO/MA": "MA Plan Type: PPO", MSP: "", "Hospital/SNF": "" };
  const result = parseApexNoridianResult([
    "Part A - Beneficiary Details",
    "Effective Date: 01/01/2020",
    "Benefit Period: 01/01/2024 - 12/31/2024",
    "Part B - Beneficiary Details",
    "Effective Date: 07/01/2021",
    "Termination Date:",
    "Part B - Deductible and QMB Information",
    "Benefit Period: 01/01/2026 - 12/31/2026",
    "QMB Enrolled: No",
    "Benefit Period: 01/01/2025 - 12/31/2025",
  ].join("\n"), benefits, transactionId, new Date(2027, 0, 1));

  assert.deepEqual(Object.keys(result), [...APEX_NORIDIAN_OUTPUT_HEADERS]);
  assert.deepEqual(Object.values(result), ["Active", "01/01/2026", "12/31/2026", "000AB-1234", "MA Plan Type: PPO", "-", "-", "", "", "Member's plan is eff from 01/01/2026 still active, HMO found, network status unavailable, Tx ID: 000AB-1234."]);
  assert.equal(Object.hasOwn(result, "In Network / Out of Network"), false);
  assert.equal(parseApexNoridianResult("Part A Beneficiary Details\nEffective Date: 01/01/2020", benefits, "")["Eff Date"], "");

  const missingFirstPeriod = parseApexNoridianResult([
    "Part B - Beneficiary Details",
    "Effective Date: 07/01/2021",
    "Part B - Deductible and QMB Information",
    "Benefit Period: N/A",
    "Benefit Period: 01/01/2025 - 12/31/2025",
  ].join("\n"), benefits, "");
  assert.equal(missingFirstPeriod["Eff Date"], "");
  assert.equal(missingFirstPeriod["Termed date"], "");
});

test("Noridian accepts a transaction ID only from the matching beneficiary's result header", () => {
  const subscriber = "1XX2XX3XX44";
  const header = "Medicare Number: 1XX2XX3XX44\nTransaction ID: 00001234";
  assert.equal(readApexNoridianTransactionId("Transaction ID: 999999\nEligibility Benefits Response\n" + header, subscriber), "00001234");
  assert.equal(readApexNoridianTransactionId("Eligibility Benefits Response\nTransaction ID\n00001234\nMedicare Number\n1XX2XX3XX44", subscriber), "00001234");
  assert.equal(readApexNoridianTransactionId("Transaction ID: 999999\n" + header, subscriber), "");
  assert.equal(readApexNoridianTransactionId(header, "2XX2XX3XX44"), "");
  assert.equal(readApexNoridianTransactionId(header + "\nTransaction ID: 999999", subscriber), "");
  assert.equal(readApexNoridianTransactionId("Medicare Number: 1XX2XX3XX44\nPart B - Beneficiary Details\nTransaction ID: 999999", subscriber), "");
});

test("Part B entitlement dates alone do not populate the workbook date columns", () => {
  const result = parseApexNoridianResult([
    "Part B - Beneficiary Details",
    "Effective Date: 07/01/2021",
    "Termination Date: 06/30/2026",
  ].join("\n"), { "HMO/MA": "", MSP: "", "Hospital/SNF": "" }, "", new Date(2026, 11, 7));

  assert.equal(result["Coverage Status"], "Inactive");
  assert.equal(result["Eff Date"], "");
  assert.equal(result["Termed date"], "");
});

test("Noridian notes summarize the no-benefits response using the first benefit period and transaction ID", () => {
  const eligibility = [
    "Part B - Beneficiary Details",
    "Coverage Status: Active",
    "Network Status: In Network",
    "Part B - Deductible and QMB Information",
    "Benefit Period: 01/01/2026 - 12/31/2026",
    "Benefit Period: 01/01/2025 - 12/31/2025",
  ].join("\n");
  const noBenefits = "No benefits available for the requested date span.";
  const result = parseApexNoridianResult(eligibility, {
    "HMO/MA": noBenefits,
    MSP: noBenefits,
    "Hospital/SNF": noBenefits,
  }, "00001234");

  assert.equal(result.Notes, "Medicare is primary, member's plan is eff from 01/01/2026 still active, and no benefits for HMO and it is In-Network, Transaction ID: 00001234.");

  const partial = parseApexNoridianResult(eligibility.replace("Network Status: In Network\n", ""), {
    "HMO/MA": "",
    MSP: "Policy Number: Example Policy",
    "Hospital/SNF": "No records found.",
  }, "");
  assert.equal(partial.Notes, "Member's plan is eff from 01/01/2026 still active, and no benefits for Hospital/SNF and network status unavailable, Transaction ID: unavailable.");

  const unreadable = parseApexNoridianResult(eligibility, { "HMO/MA": "", MSP: "", "Hospital/SNF": "" }, "00001234");
  assert.equal(unreadable.Notes, "Member's plan is eff from 01/01/2026 still active. Noridian benefit information unavailable for HMO/MA, MSP, Hospital/SNF. Transaction ID: 00001234.");
});

test("Noridian chooses the secondary statement only when MSP indicates Medicare is secondary", () => {
  const eligibility = [
    "Part B - Beneficiary Details",
    "Coverage Status: Active",
    "Network Status: In Network",
    "Part B - Deductible and QMB Information",
    "Benefit Period: 01/01/2026 - 12/31/2026",
  ].join("\n");
  const msp = [
    "Medicare Secondary Payer (MSP) Benefit Information",
    "Insurer Name: ANTHEM",
    "Policy Number: Example Policy",
    "MSP Diagnosis Code:",
    "Effective Date: 02/01/2026",
    "Termination Date:",
    "Insurer Type: 12",
  ].join("\n");
  const benefits = { "HMO/MA": "No benefits available for the requested date span.", MSP: msp, "Hospital/SNF": "" };
  const today = new Date(2026, 11, 8);
  const primary = { payer: "BCBS", effectiveDate: "01/01/2026", status: "Active", planType: "PPO", network: "In Network" };
  const result = parseApexNoridianResult(eligibility, benefits, "00001234", today, primary);

  const secondaryNote = "Medicare is secondary, member's plan is eff from 01/01/2026 still active, no HMO, As per portal MSP found as ANTHEM, eff from 02/01/2026 still active, In-Network, Tx ID: 00001234.@ AS";
  const primaryNote = "BCBS is primary, member's plan is eff from 01/01/2026 still active with PPO, In-Network.";
  assert.equal(result.Notes, secondaryNote);

  const portalOnly = parseApexNoridianResult(eligibility, benefits, "00001234", today);
  assert.equal(portalOnly.Notes, secondaryNote);

  const ended = parseApexNoridianResult(eligibility, {
    ...benefits, MSP: msp.replace("Termination Date:", "Termination Date: 06/30/2026"),
  }, "00001234", today, primary);
  assert.equal(ended.Notes, primaryNote);

  const empty = parseApexNoridianResult(eligibility, {
    ...benefits, MSP: "Medicare Secondary Payer (MSP) Benefit Information\nNo benefits available for the requested date span.",
  }, "00001234", today, primary);
  assert.equal(empty.Notes, primaryNote);

  const reported = parseApexNoridianResult(eligibility, {
    ...benefits, MSP: "Payer Status: Medicare is secondary",
  }, "00001234", today, primary);
  assert.match(reported.Notes, /^Medicare is secondary,/);
});

test("Noridian exports HMO dates separately and uses the HMO found note for historical coverage", () => {
  const eligibility = [
    "Part B - Beneficiary Details",
    "Coverage Status: Active",
    "Network Status: In Network",
    "Part B - Deductible and QMB Information",
    "Benefit Period: 01/01/2026 - 12/31/2026",
  ].join("\n");
  const hmo = [
    "Health Maintenance Organization/Medicare Advantage (HMO/MA) Benefit Information",
    "Insurer Name: Example Insurer",
    "Effective Date: 01/01/2025",
    "Termination Date: 12/31/2025",
    "MA Plan Type: Preferred Provider Organization (PPO)",
  ].join("\n");
  const benefits = { "HMO/MA": hmo, MSP: "No benefits available for the requested date span.", "Hospital/SNF": "" };
  const today = new Date(2026, 11, 8);
  const historical = parseApexNoridianResult(eligibility, benefits, "604782115", today);

  assert.equal(historical["Eff Date"], "01/01/2026");
  assert.equal(historical["Termed date"], "12/31/2026");
  assert.equal(historical["HMO/MA Effective Date"], "01/01/2025");
  assert.equal(historical["HMO/MA Termination Date"], "12/31/2025");
  assert.equal(historical.Notes, "Medicare is primary, member's plan is eff from 01/01/2026 still active, HMO found, In-Network, Tx ID: 604782115.");

  const currentHmo = parseApexNoridianResult(eligibility, {
    ...benefits,
    "HMO/MA": hmo + "\nInsurer Name: Current Plan\nEffective Date: 01/01/2026\nTermination Date:",
  }, "604782115", today);
  assert.equal(currentHmo["HMO/MA Effective Date"], "01/01/2025\n01/01/2026");
  assert.equal(currentHmo["HMO/MA Termination Date"], "12/31/2025\n-");
  assert.equal(currentHmo.Notes, "Member's plan is eff from 01/01/2026 still active, HMO found, In-Network, Tx ID: 604782115.");
});

test("Noridian notes show inactive SNF when the Hospital/SNF stay has ended", () => {
  const eligibility = [
    "Part B - Beneficiary Details",
    "Coverage Status: Active",
    "Network Status: In Network",
    "Part B - Deductible and QMB Information",
    "Benefit Period: 01/01/2026 - 12/31/2026",
  ].join("\n");
  const noBenefits = "No benefits available for the requested date span.";
  const benefits = { "HMO/MA": noBenefits, MSP: noBenefits, "Hospital/SNF": "Hospital/SNF - Inpatient SNF Hospital Summary" };
  const stay = { admitDate: "01/25/2026", endDate: "01/28/2026" };
  const today = new Date(2026, 11, 8);
  const past = parseApexNoridianResult(eligibility, benefits, "00001234", today, {}, [stay]);
  assert.equal(past.Notes, "Medicare is primary, member's plan is eff from 01/01/2026 still active, no HMO, In-Network, inactive SNF, Tx ID: 00001234.");

  const active = parseApexNoridianResult(eligibility, benefits, "00001234", new Date(2026, 0, 28), {}, [stay]);
  assert.match(active.Notes, /, active SNF,/);

  const undated = parseApexNoridianResult(eligibility, benefits, "00001234", today, {}, [stay, { ...stay, endDate: "" }]);
  assert.match(undated.Notes, /, SNF found,/);
});

test("Noridian opens each benefit tab and reads the Hospital/SNF stay dates from the table", async () => {
  const panels: Record<string, string> = {
    "#eligibility": "Part B: Beneficiary Information\nEffective Date: 07/01/2021\nPart B - Deductible and QMB Information\nBenefit Period: 01/01/2026 - 12/31/2026",
    "#hmo": "Insurer Name: Example Plan\nMA Plan Type: HMO",
    "#msp": "No benefits available for the requested date span.",
    "#snf-inpatient": "Hospital Summary\nEarliest Billing Date: 01/06/2026\nSNF Summary\nDays Remaining: 12",
  };
  const clicked: string[] = [];
  let resultHeader = "Medicare Number: 1XX2XX3XX44\nTransaction ID: 00001234";
  let renderedResponse = "";
  let viewAllOpened = false;
  const reads: Record<string, number> = {};
  let eligibilityClicks = 0;
  let eligibilityOnRecheck = "";
  const page = {
    async waitForTimeout(delay: number) { assert.equal(delay, 1000); },
    getByText(pattern: RegExp) {
      if (pattern.test("View All")) {
        return {
          filter() { return this; },
          first() { return this; },
          async isVisible() { return Boolean(renderedResponse); },
          async click() { viewAllOpened = true; },
        };
      }
      assert.ok(pattern.test("Eligibility Benefits Response"));
      return {
        filter() { return this; },
        first() { return this; },
        locator() {
          let expectedText: RegExp | undefined;
          return {
            filter(options: { hasText: RegExp }) { expectedText = options.hasText; return this; },
            first() { return this; },
            async waitFor() {
              if (expectedText && !expectedText.test(resultHeader + "\n" + (renderedResponse || panels["#eligibility"]))) {
                throw new errors.TimeoutError("No response text");
              }
            },
            async evaluateAll(read: (elements: unknown[]) => unknown) {
              return read([{ innerText: "Eligibility Benefits Response\n" + resultHeader + "\n" + (renderedResponse || panels["#eligibility"]) }]);
            },
          };
        },
      };
    },
    locator(selector: string) {
      let expectedText: RegExp | undefined;
      return {
        first() { return this; },
        filter(options: { hasText: RegExp }) { expectedText = options.hasText; return this; },
        async isVisible() { return true; },
        async click() {
          clicked.push(selector);
          if (selector === 'a[href="#eligibility"]') eligibilityClicks += 1;
        },
        async waitFor() {
          assert.equal(clicked.at(-1), `a[href="${selector}"]`);
          if (expectedText && !expectedText.test(panels[selector])) throw new errors.TimeoutError("No detail text");
        },
        async innerText() {
          assert.equal(clicked.at(-1), `a[href="${selector}"]`);
          reads[selector] = (reads[selector] ?? 0) + 1;
          if (reads[selector] <= 3 && selector === "#eligibility") {
            return "Part B - Beneficiary Details\nEffective Date:";
          }
          if (reads[selector] <= 3 && selector === "#hmo") return "HMO/MA Benefit Information";
          if (selector === "#eligibility" && eligibilityClicks >= 2 && eligibilityOnRecheck) return eligibilityOnRecheck;
          return panels[selector];
        },
        async evaluateAll(read: (elements: unknown[]) => unknown) {
          assert.equal(selector, "#snf-inpatient table:visible");
          const rows = [
            ["Location", "Billing NPI", "Admit Date", "End Date", "Discharge Status"],
            ["Hospital", "1234567890", "01/25/2000", "01/28/2000", "Click here for Discharge Status"],
          ].map((values) => ({
            cells: values.map((innerText) => ({ innerText })),
            getClientRects: () => [1],
          }));
          return read([{ rows }]);
        },
      };
    },
  } as unknown as Page;

  const readInquiry = () => readApexNoridianInquiry(page, "1XX2XX3XX44");
  const inquiry = await readInquiry();
  assert.equal(inquiry.transactionId, "00001234");
  assert.deepEqual(clicked, []);
  const result = await extractApexNoridianResult(page, inquiry);
  assert.deepEqual(clicked, [
    'a[href="#eligibility"]', 'a[href="#hmo"]', 'a[href="#msp"]', 'a[href="#snf-inpatient"]',
  ]);
  assert.equal(result["HMO/MA"], panels["#hmo"]);
  assert.equal(result.MSP, panels["#msp"]);
  assert.equal(result["Hospital/SNF"], panels["#snf-inpatient"]);
  assert.equal(result["Transaction ID"], "00001234");
  assert.equal(result["Coverage Status"], "Active");
  assert.equal(result["Eff Date"], "01/01/2026");
  assert.ok(reads["#eligibility"] > 3 && reads["#hmo"] > 3);
  assert.match(result.Notes, /inactive SNF, Tx ID: 00001234\.$/);

  resultHeader = "Medicare Number: 2XX2XX3XX44\nTransaction ID: 999999";
  await assert.rejects(readInquiry(), /verifiable Transaction ID/);
  resultHeader = "Medicare Number: 1XX2XX3XX44\nTransaction ID: 00001234";
  panels["#eligibility"] = "Part B: Deductible & QMB Information\nBenefit Period: 01/01/2026 - 12/31/2026";
  const deductibleOnly = await extractApexNoridianResult(page, await readInquiry());
  assert.equal(deductibleOnly["Eff Date"], "01/01/2026");
  panels["#eligibility"] = "Part B - Beneficiary Details\nEffective Date:";
  const partial = await extractApexNoridianResult(page, await readInquiry());
  assert.equal(partial["Eff Date"], "");
  assert.equal(partial["HMO/MA"], panels["#hmo"]);
  panels["#eligibility"] = "Loading";
  assert.equal((await readInquiry()).transactionId, "00001234");
  assert.equal((await extractApexNoridianResult(page, await readInquiry()))["Transaction ID"], "00001234");

  renderedResponse = "Part B - Deductible and QMB Information\nBenefit Period: 01/01/2026 - 12/31/2026\nBenefit Period: 01/01/2025 - 12/31/2025";
  const fromViewAll = await extractApexNoridianResult(page, await readInquiry());
  assert.equal(viewAllOpened, true);
  assert.equal(fromViewAll["Transaction ID"], "00001234");
  assert.equal(fromViewAll["Eff Date"], "01/01/2026");
  assert.equal(fromViewAll["Termed date"], "12/31/2026");

  panels["#eligibility"] = [
    "Part B - Beneficiary Details",
    "Coverage Status: Active",
    "Network Status: In Network",
    "Part B - Deductible and QMB Information",
    "Benefit Period: 01/01/2026 - 12/31/2026",
  ].join("\n");
  panels["#hmo"] = "HMO/MA Benefit Information";
  panels["#msp"] = "Medicare Secondary Payer (MSP) Benefit Information";
  panels["#snf-inpatient"] = "";
  renderedResponse = [
    panels["#eligibility"],
    "Health Maintenance Organization/Medicare Advantage (HMO/MA) Benefit Information",
    "No HMO/MA benefits were found.",
    "Medicare Secondary Payer (MSP) Benefit Information",
    "No MSP records.",
    "Hospital/SNF - Inpatient SNF Hospital Summary",
    "No data",
    "End-Stage Renal Disease (ESRD) Benefit Information",
    "No benefits available for ESRD.",
  ].join("\n");
  viewAllOpened = false;
  const noBenefits = await extractApexNoridianResult(page, await readInquiry());
  assert.equal(viewAllOpened, true);
  assert.match(noBenefits["Hospital/SNF"], /No data$/);
  assert.equal(noBenefits.Notes, "Medicare is primary, member's plan is eff from 01/01/2026 still active, and no benefits for HMO and it is In-Network, Transaction ID: 00001234.");

  eligibilityClicks = 0;
  renderedResponse = "";
  panels["#eligibility"] = "Part B - Beneficiary Details\nCoverage Status: Active\nNetwork Status: In Network";
  eligibilityOnRecheck = [
    "Part B - Deductible and QMB Information",
    "Benefit Period: 01/01/2026 to 12/31/2026",
    "Benefit Period: 01/01/2025 to 12/31/2025",
  ].join("\n");
  panels["#hmo"] = "No HMO/MA benefits were found.";
  panels["#msp"] = "No MSP records.";
  panels["#snf-inpatient"] = "No data";
  const rechecked = await extractApexNoridianResult(page, await readInquiry());
  assert.equal(eligibilityClicks, 2);
  assert.equal(rechecked["Eff Date"], "01/01/2026");
  assert.equal(rechecked["Termed date"], "12/31/2026");
  assert.equal(rechecked["Coverage Status"], "Active");
  assert.equal(rechecked.Notes, noBenefits.Notes);

  eligibilityClicks = 0;
  panels["#hmo"] = "Insurer Name: Example Medicare Advantage\nEffective Date: 01/01/2025";
  panels["#msp"] = "Insurer Name: Example MSP\nEffective Date: 02/01/2025";
  panels["#snf-inpatient"] = "Hospital Summary\nEarliest Billing Date: 03/01/2025";
  const withBenefits = await extractApexNoridianResult(page, await readInquiry());
  assert.equal(eligibilityClicks, 2);
  assert.equal(withBenefits["Eff Date"], "01/01/2026");
  assert.equal(withBenefits["Termed date"], "12/31/2026");
});
