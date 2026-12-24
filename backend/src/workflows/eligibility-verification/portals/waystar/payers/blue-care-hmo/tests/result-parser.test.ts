
import assert from "node:assert/strict";
import test from "node:test";
import { blueCareHmoPayer } from "..";

test("parses BlueCare HMO as a separate payer", () => {
  const result = blueCareHmoPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    patientInformation: { relationshipToSubscriber: "Self" },
    subscriberCoverageInformation: { insuranceType: "Commercial" },
    healthBenefitPlanCoverage: {
      coverageDescription: "HMO",
      eligibilityBeginDate: "01/01/2026",
      eligibilityEndDate: "12/31/2026",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(
    blueCareHmoPayer.portalPayerName,
    "Florida Blue Medicare (FBM01)"
  );
  assert.equal(result.payerId, "blue-care-hmo");
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.effectiveDate, "01/01/2026");
  assert.equal(result.terminationDate, "12/31/2026");
  assert.equal(result.relationshipToSubscriber, "Self");
  assert.equal(result.coverageDescription, "HMO");
  assert.equal(result.insuranceType, "Commercial");
});

test("uses BlueCare HMO Plan Date when eligibility dates are absent", () => {
  const result = blueCareHmoPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberCoverageInformation: {
      planDate: "01/01/2023 to 12/31/9999",
      insuranceType: "Commercial",
    },
    healthBenefitPlanCoverage: { coverageDescription: "HMO" },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.effectiveDate, "01/01/2023");
  assert.equal(result.terminationDate, "12/31/9999");
  assert.equal(result.planDate, "01/01/2023 to 12/31/9999");
});

test("uses BlueCare HMO Plan Begin Date before the Plan Date start", () => {
  const result = blueCareHmoPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberCoverageInformation: {
      planBeginDate: "01/01/2024",
      planDate: "12/03/2023 to 12/31/9999",
    },
    healthBenefitPlanCoverage: { coverageDescription: "HMO" },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.effectiveDate, "01/01/2024");
  assert.equal(result.terminationDate, "12/31/9999");
});
