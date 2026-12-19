import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getMatchingPolicy } from "../project-config";
import serviceDateWorkflow from "./service-date-workflow.js";
import sharedClaimWorkflow from "./shared-claim-workflow.js";

const { processParsedSearchResults } = sharedClaimWorkflow;

function resultRow(billedAmount: string) {
  return {
    index: 0,
    serviceDate: "07/21/2026",
    billedAmount,
    patientId: "",
    patientName: "ARZATE, MARISELA",
    finalizedDate: "08/11/2026",
    finalizedDateValue: new Date("2026-08-11"),
    claimNumber: "EBY2YJ9H600",
    status: { type: "unsupported", display: "PAID" },
  };
}

const inputRow = {
  data: {
    "Service Date": "07/21/2026",
    Charges: "3987.00",
    "Payer Name": "Aetna",
  },
};

describe("Availity shared result matching", () => {
  it("ignores billed amount when the project matching policy disables it", async () => {
    const result = await processParsedSearchResults(
      {},
      inputRow,
      "TEST PROVIDER",
      { total: 1 },
      "HIPAA Standard",
      [resultRow("$1,329.00")],
      "failed",
      { matchingPolicy: { matchBilledAmount: false } },
    );

    assert.equal(result.status, "success");
    assert.equal(result.matchCount, 1);
    assert.match(result.matchDetails, /Service Date/);
    assert.doesNotMatch(result.matchDetails, /Service Date \+ Charges/);
  });

  it("continues matching billed amount when the policy enables it", async () => {
    const result = await processParsedSearchResults(
      {},
      inputRow,
      "TEST PROVIDER",
      { total: 1 },
      "HIPAA Standard",
      [resultRow("$1,329.00")],
      "failed",
      { matchingPolicy: { matchBilledAmount: true } },
    );

    assert.equal(result.status, "failed");
    assert.equal(result.matchCount, 0);
    assert.match(result.notes, /Service Date \+ Charges/);
  });

  it("distinguishes an unreadable Charm service date from a date mismatch", async () => {
    const result = await processParsedSearchResults(
      {},
      inputRow,
      "TEST PROVIDER",
      { total: 1 },
      "HIPAA Standard",
      [{ ...resultRow("--"), serviceDate: "" }],
      "failed",
      { projectId: "charm" },
    );

    assert.equal(result.matchCount, 0);
    assert.match(result.notes, /No Service Date could be read/);
  });

  for (const sourceTab of ["HIPAA Standard", "Service Dates"]) {
    it(`matches Charm Sentara ${sourceTab} by service date, patient name, and DOB only`, async () => {
      const matchingPolicy = getMatchingPolicy("charm", "SENTARA HEALTH PLANS");
      const row = {
        data: {
          ...inputRow.data,
          "Payer Name": "Sentara Health Plans",
          "Patient Name": "Synthetic Patient",
          "Patient DOB": "1/1/1980",
          "Patient ID": "INPUT-ID",
          "Subscriber No": "INPUT-MEMBER",
        },
      };
      const portalRow = {
        ...resultRow("--"),
        patientName: "Patient, Synthetic",
        patientDob: "01/01/1980",
        patientId: "PORTAL-ID",
        memberId: "PORTAL-MEMBER",
      };
      const check = (candidate: typeof portalRow, claimRow = row) =>
        sourceTab === "Service Dates"
          ? serviceDateWorkflow.processServiceDateResults({}, claimRow, "TEST PROVIDER", { total: 1 }, {
            matchingPolicy,
            resultRows: [candidate],
            extractMatchedRow: async () => ({ type: "unsupported" }),
          })
          : processParsedSearchResults({}, claimRow, "TEST PROVIDER", { total: 1 }, sourceTab, [candidate], "failed", { matchingPolicy });

      const matched = await check(portalRow);
      assert.equal(matched.status, "success");
      assert.match(matched.matchDetails ?? "", /Match Rule: Service Date \+ Patient Name \+ DOB/);
      for (const candidate of [
        { ...portalRow, patientName: "Another Patient" },
        { ...portalRow, patientDob: "01/02/1980" },
        { ...portalRow, patientDob: "" },
        { ...portalRow, serviceDate: "07/22/2026" },
        { ...portalRow, serviceDate: "" },
      ]) {
        assert.equal((await check(candidate)).matchCount, 0);
      }
      const noDob = { data: { ...row.data, "Patient DOB": "" } };
      assert.equal((await check({ ...portalRow, patientDob: "" }, noDob)).matchCount, 0);
    });

    it(`requires the Anthem-VA patient name before extracting ${sourceTab} details`, async () => {
      const matchingPolicy = getMatchingPolicy("charm", "Anthem - VA");
      const row = {
        data: { ...inputRow.data, "Patient Name": "Synthetic Patient", "Patient ID": "123", Charges: "" },
      };
      const portalRow = {
        ...resultRow("$1,329.00"),
        patientId: "123",
        patientName: "PATIENT, SYNTHETIC",
      };
      const check = (candidate: typeof portalRow, charges = "") => {
        const claimRow = { data: { ...row.data, Charges: charges } };
        return sourceTab === "Service Dates"
          ? serviceDateWorkflow.processServiceDateResults({}, claimRow, "TEST PROVIDER", { total: 1 }, {
            matchingPolicy,
            resultRows: [candidate],
            extractMatchedRow: async () => ({ type: "unsupported" }),
          })
          : processParsedSearchResults({}, claimRow, "TEST PROVIDER", { total: 1 }, sourceTab, [candidate], "failed", { matchingPolicy });
      };

      for (const patientName of ["Another Patient", ""]) {
        const mismatch = await check({ ...portalRow, patientName });
        assert.equal(mismatch.status, "failed");
        assert.equal(mismatch.matchCount, 0);
        assert.match(mismatch.notes, /Patient Name mismatch/);
      }
      assert.equal((await check(portalRow)).status, "success");
      assert.equal((await check(portalRow, "3987.00")).matchCount, 0);
      assert.equal((await check(portalRow, "1329.00")).status, "success");
    });
  }
});
