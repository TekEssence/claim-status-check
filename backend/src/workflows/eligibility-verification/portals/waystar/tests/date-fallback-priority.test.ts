import test from "node:test";
import assert from "node:assert/strict";
import { parseWaystarEligibilityResult } from "../payers/eligibility-result-parser";
import type { EligibilityInputRow } from "../../../types";

const baseRow: EligibilityInputRow = {
  originalIndex: 2,
  memberId: "W123456789",
  dateOfBirth: "01/01/1980",
};

test("prefers Eligibility Begin Date and Eligibility End Date over Plan Date and Plan Begin Date", () => {
  const result = parseWaystarEligibilityResult(
    {
      overallStatus: "Active Coverage",
      healthBenefitPlanCoverage: {
        eligibilityBeginDate: "01/01/2026",
        eligibilityEndDate: "12/31/2026",
      },
      subscriberCoverageInformation: {
        planDate: "02/01/2026 to 11/30/2026",
        planBeginDate: "03/01/2026",
      },
    },
    baseRow,
    "aetna",
  );

  assert.equal(result.effectiveDate, "01/01/2026");
  assert.equal(result.terminationDate, "12/31/2026");
});

test("falls back to Plan Date when Eligibility Begin Date and Eligibility End Date are unavailable", () => {
  const result = parseWaystarEligibilityResult(
    {
      overallStatus: "Active Coverage",
      healthBenefitPlanCoverage: {},
      subscriberCoverageInformation: {
        planDate: "02/01/2026 to 11/30/2026",
        planBeginDate: "03/01/2026",
      },
    },
    baseRow,
    "bcbs-ppo",
  );

  assert.equal(result.effectiveDate, "02/01/2026");
  assert.equal(result.terminationDate, "11/30/2026");
});

test("falls back to Plan Begin Date when both Eligibility Begin Date and Plan Date are unavailable", () => {
  const result = parseWaystarEligibilityResult(
    {
      overallStatus: "Active Coverage",
      healthBenefitPlanCoverage: {},
      subscriberCoverageInformation: {
        planBeginDate: "03/01/2026",
      },
    },
    baseRow,
    "cigna",
  );

  assert.equal(result.effectiveDate, "03/01/2026");
  assert.equal(result.terminationDate, undefined);
});

test("leaves Effective Date and End Date undefined when all three sources are unavailable", () => {
  const result = parseWaystarEligibilityResult(
    {
      overallStatus: "Active Coverage",
      healthBenefitPlanCoverage: {},
      subscriberCoverageInformation: {},
    },
    baseRow,
    "uhc",
  );

  assert.equal(result.effectiveDate, undefined);
  assert.equal(result.terminationDate, undefined);
});
