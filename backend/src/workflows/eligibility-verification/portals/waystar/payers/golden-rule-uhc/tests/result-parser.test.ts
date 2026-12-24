import assert from "node:assert/strict";
import test from "node:test";
import { goldenRuleUhcPayer } from "..";
import { getWaystarPayer, matchWaystarPayer } from "../../../payer-registry";
import { routeWaystarRowsByPayer } from "../../../input";

test("golden rule UHC reuses the UnitedHealthcare eligibility contract", () => {
  const result = goldenRuleUhcPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberCoverageInformation: {
      planBeginDate: "01/01/2026",
      insuranceType: "Managed Medicare",
    },
    healthBenefitPlanCoverage: {
      coverageDescription: "UHC MEDICARE PPO",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.payerId, "golden-rule-uhc");
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.effectiveDate, "01/01/2026");
  assert.equal(result.relationshipToSubscriber, "Self");
  assert.equal(result.planType, "UHC MEDICARE PPO");
  assert.equal(result.insuranceType, "Managed Medicare");
  assert.deepEqual(result.benefits, []);
});

test("golden rule UHC registers the dedicated Waystar portal payer name", () => {
  assert.equal(goldenRuleUhcPayer.id, "golden-rule-uhc");
  assert.equal(goldenRuleUhcPayer.name, "GOLDEN RULE UHC");
  assert.equal(goldenRuleUhcPayer.portalPayerName, "Golden Rule Insurance Company (37602)");
  assert.equal(getWaystarPayer("golden-rule-uhc"), goldenRuleUhcPayer);
});

test("routes the incoming UHC GOLDEN RULE payer name to Golden Rule UHC", () => {
  assert.equal(matchWaystarPayer("UHC GOLDEN RULE")?.id, "golden-rule-uhc");
  assert.equal(matchWaystarPayer("UHC Golden Rule PPO")?.id, "golden-rule-uhc");

  const routing = routeWaystarRowsByPayer([
    { Payer: "UHC GOLDEN RULE", "Member ID": "GR-123" },
  ]);
  assert.deepEqual(
    routing.batches.map((batch) => [batch.payerId, batch.payerName]),
    [["golden-rule-uhc", "GOLDEN RULE UHC"]],
  );
  assert.equal(routing.unsupportedRows.length, 0);
});

test("golden rule UHC extracts Eligibility Begin Date when Plan Begin Date is absent", () => {
  const result = goldenRuleUhcPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    healthBenefitPlanCoverage: {
      eligibilityBeginDate: "02/01/2026",
      eligibilityEndDate: "12/31/2026",
      coverageDescription: "GOLDEN RULE PPO",
    },
    subscriberCoverageInformation: {
      insuranceType: "Commercial",
    },
  }, { originalIndex: 3, raw: {} });

  assert.equal(result.payerId, "golden-rule-uhc");
  assert.equal(result.effectiveDate, "02/01/2026");
  assert.equal(result.terminationDate, "12/31/2026");
});

test("golden rule UHC preserves Eligibility Begin Date > Plan Date > Plan Begin Date fallback priority", () => {
  const withEligibilityBegin = goldenRuleUhcPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    healthBenefitPlanCoverage: {
      eligibilityBeginDate: "01/15/2026",
    },
    subscriberCoverageInformation: {
      planDate: "02/01/2026 to 11/30/2026",
      planBeginDate: "03/01/2026",
    },
  }, { originalIndex: 4, raw: {} });
  assert.equal(withEligibilityBegin.effectiveDate, "01/15/2026");

  const withPlanDate = goldenRuleUhcPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    healthBenefitPlanCoverage: {},
    subscriberCoverageInformation: {
      planDate: "02/01/2026 to 11/30/2026",
      planBeginDate: "03/01/2026",
    },
  }, { originalIndex: 5, raw: {} });
  assert.equal(withPlanDate.effectiveDate, "02/01/2026");
  assert.equal(withPlanDate.terminationDate, "11/30/2026");
});
