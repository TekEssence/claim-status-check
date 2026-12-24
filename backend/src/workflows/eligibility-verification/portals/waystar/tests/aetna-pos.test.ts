import assert from "node:assert/strict";
import test from "node:test";
import { getWaystarPayer, matchWaystarPayer } from "../payer-registry";

test("AETNA POS routes to its own payer and reuses the Aetna response contract", () => {
  assert.equal(matchWaystarPayer("AETNA POS")?.id, "aetna-pos");
  assert.equal(matchWaystarPayer("Aetna POS")?.id, "aetna-pos");
  assert.equal(matchWaystarPayer("Aetna POS Plan")?.id, "aetna-pos");

  const payer = getWaystarPayer("aetna-pos");
  assert.equal(payer.portalPayerName, "Aetna (60054)");

  const result = payer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    sectionStatuses: [{ title: "Health Benefit Plan Coverage", status: "Active" }],
    subscriberInformation: {
      patientName: "TEST MEMBER",
      memberId: "TEST123",
      dateOfBirth: "01/02/1980",
      sex: "F",
    },
    subscriberCoverageInformation: {
      planSponsor: "Aetna",
      planBeginDate: "02/15/2025",
      premiumPaidToDateEnd: "06/30/2026",
    },
    healthBenefitPlanCoverage: {
      eligibilityBeginDate: "01/01/2026",
      eligibilityEndDate: "12/31/2026",
      planStatus: "Active",
      planType: "POS",
    },
    general: {
      primaryCareProvider: "RESPONSE PCP MUST NOT BE USED",
      ipa: "RESPONSE IPA",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.payerId, "aetna-pos");
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.effectiveDate, "01/01/2026");
  assert.equal(result.terminationDate, "12/31/2026");
  assert.equal(result.patientName, "TEST MEMBER");
  assert.equal(result.memberId, "TEST123");
  assert.equal(result.dateOfBirth, "01/02/1980");
  assert.equal(result.sex, "F");
  assert.equal(result.planDate, "02/15/2025");
  assert.equal(result.premiumPaidEndDate, "06/30/2026");
  assert.equal(result.ipa, "RESPONSE IPA");
  assert.equal(result.primaryCareProvider, undefined);
});

test("AETNA POS does not change existing Aetna or Aetna Open Access identities", () => {
  assert.equal(matchWaystarPayer("Aetna")?.id, "aetna");
  assert.equal(matchWaystarPayer("Aetna Open Access")?.id, "aetna-open-access");
});
