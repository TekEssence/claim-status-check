import assert from "node:assert/strict";
import test from "node:test";
import { getWaystarPayer, matchWaystarPayer } from "../payer-registry";

test("Rail Road Medicare Part B-Palmetto routes to its own payer and reuses Medicare parsing", () => {
  assert.equal(matchWaystarPayer("Rail Road Medicare Part B-Palmetto")?.id, "railroad-medicare");
  assert.equal(matchWaystarPayer("Rail Road Medicare Part B Palmetto")?.id, "railroad-medicare");
  assert.equal(matchWaystarPayer("Railroad Medicare Part B-Palmetto")?.id, "railroad-medicare");
  assert.equal(matchWaystarPayer("Railroad Medicare")?.id, "railroad-medicare");

  const payer = getWaystarPayer("railroad-medicare");
  assert.equal(payer.portalPayerName, "Rail Road Medicare (Z1073)");

  const result = payer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    sectionStatuses: [{ title: "Medicare Part B", status: "Active" }],
    subscriberInformation: {
      patientName: "TEST MEMBER",
      memberId: "TESTRR123",
      dateOfBirth: "01/02/1955",
      sex: "M",
    },
    healthBenefitPlanCoverage: {
      eligibilityBeginDate: "01/01/2026",
      planStatus: "Active",
      planType: "Medicare Part B",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.payerId, "railroad-medicare");
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.planType, "Medicare Part B");
  assert.equal(result.effectiveDate, "01/01/2026");
  assert.equal(result.patientName, "TEST MEMBER");
  assert.equal(result.memberId, "TESTRR123");
});

test("Rail Road Medicare extracts Medicare Part B from Benefit Information in healthBenefitPlanCoverage", () => {
  const payer = getWaystarPayer("railroad-medicare");
  const result = payer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    healthBenefitPlanCoverage: {
      benefitInformation: "Medicare Part B",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.planType, "Medicare Part B");
});

test("Rail Road Medicare extracts Medicare Part B from Plan Information in healthBenefitPlanCoverage", () => {
  const payer = getWaystarPayer("railroad-medicare");
  const result = payer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    healthBenefitPlanCoverage: {
      planInformation: "Medicare Part B",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.planType, "Medicare Part B");
});

test("Rail Road Medicare extracts Medicare Part B from Benefit Information in benefitSections", () => {
  const payer = getWaystarPayer("railroad-medicare");
  const result = payer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    healthBenefitPlanCoverage: {
      benefitSections: [
        {
          entries: [
            { title: "Benefit Information", value: "Medicare Part B" },
          ],
        },
      ],
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.planType, "Medicare Part B");
});

test("Rail Road Medicare extracts Medicare Part B from Plan Information in benefitSections", () => {
  const payer = getWaystarPayer("railroad-medicare");
  const result = payer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    healthBenefitPlanCoverage: {
      benefitSections: [
        {
          entries: [
            { title: "Plan Information", rows: [{ label: "Plan", value: "Medicare Part B" }] },
          ],
        },
      ],
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.planType, "Medicare Part B");
});

test("Rail Road Medicare falls back to explicit Medicare Part B description when planType is absent", () => {
  const payer = getWaystarPayer("railroad-medicare");
  const result = payer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    sectionStatuses: [{ title: "Medicare Part B", status: "Active" }],
    subscriberCoverageInformation: { insuranceType: "Medicare" },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.planType, "Medicare Part B");
});

test("Rail Road Medicare leaves planType undefined when no reliable plan description exists", () => {
  const payer = getWaystarPayer("railroad-medicare");
  const result = payer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberCoverageInformation: { insuranceType: "Commercial" },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.planType, undefined);
});

test("Rail Road Medicare does not change existing Medicare payer identity or parsing", () => {
  const medicare = matchWaystarPayer("Medicare");
  assert.equal(medicare?.id, "medicare");
  assert.equal(medicare?.portalPayerName, "Medicare A & B Eligibility (All States) (Z1073)");
  const standardResult = medicare!.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    sectionStatuses: [{ title: "Medicare Part B", status: "Active" }],
  }, { originalIndex: 2, raw: {} });
  assert.equal(standardResult.planType, undefined);
});
