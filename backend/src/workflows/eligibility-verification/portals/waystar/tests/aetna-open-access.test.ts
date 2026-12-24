import assert from "node:assert/strict";
import test from "node:test";
import { routeWaystarRowsByPayer } from "../input";
import { getWaystarPayerProjectConfig, getWaystarProjectConfig } from "../config/projects";
import { getWaystarPayer, matchWaystarPayer } from "../payer-registry";

test("Aetna Open Access routes to its own payer and reuses the Aetna response contract", () => {
  assert.equal(matchWaystarPayer("Aetna Open Access")?.id, "aetna-open-access");
  assert.equal(matchWaystarPayer("Aetna Open Access Plan")?.id, "aetna-open-access");

  const payer = getWaystarPayer("aetna-open-access");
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
      planType: "PPO (Open Access)",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.payerId, "aetna-open-access");
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.effectiveDate, "01/01/2026");
  assert.equal(result.terminationDate, "12/31/2026");
  assert.equal(result.patientName, "TEST MEMBER");
  assert.equal(result.memberId, "TEST123");
  assert.equal(result.dateOfBirth, "01/02/1980");
  assert.equal(result.sex, "F");
  assert.equal(result.planDate, "02/15/2025");
  assert.equal(result.premiumPaidEndDate, "06/30/2026");
});

test("MedRevenue Aetna Open Access resolves response dates like Aetna", () => {
  const payer = getWaystarPayer("aetna-open-access", "medrevenue");
  const result = payer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberCoverageInformation: { planBeginDate: "02/15/2025" },
    exactResponseDates: {
      eligibilityBeginDate: "01/01/2025",
      planBeginDate: "02/15/2025",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.effectiveDate, "01/01/2025");
  assert.equal(result.planDate, "02/15/2025");
});

test("MedRevenue Aetna Open Access rows keep Aetna's verified project settings", () => {
  const routing = routeWaystarRowsByPayer(
    [{ "Primary Insurance Name": "Aetna Open Access", "Member ID": "ATEST123" }],
    { projectConfig: getWaystarProjectConfig("medrevenue") },
  );
  assert.deepEqual(routing.unsupportedRows, []);
  assert.equal(routing.batches.length, 1);

  const config = getWaystarPayerProjectConfig(
    getWaystarProjectConfig("medrevenue"),
    routing.batches[0].payerId,
  );
  assert.equal(config.portalPayerName, "Aetna (60054)");
  assert.equal(config.exactAetnaDates, true);
  assert.equal(config.extractFullPayerResponse, true);
  assert.equal(config.useDateOfServiceForPlanDates, true);
});

test("Aetna Open Access does not change the existing Aetna payer identity", () => {
  assert.equal(getWaystarPayer("aetna", "medrevenue").portalPayerName, "Aetna (60054)");
  assert.equal(getWaystarPayer("aetna", "medrevenue").id, "aetna");
  assert.notEqual(getWaystarPayer("aetna-open-access", "medrevenue").id, "aetna");
});
