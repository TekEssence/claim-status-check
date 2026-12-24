import assert from "node:assert/strict";
import test from "node:test";
import { surestUhcPayer } from "..";
import { getWaystarPayer, matchWaystarPayer } from "../../../payer-registry";
import { routeWaystarRowsByPayer } from "../../../input";

test("surest UHC reuses the UnitedHealthcare eligibility contract", () => {
  const result = surestUhcPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberCoverageInformation: {
      planBeginDate: "01/01/2026 to 12/31/2026",
      insuranceType: "Commercial",
    },
    healthBenefitPlanCoverage: {
      coverageDescription: "SUREST PPO",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.payerId, "surest-uhc");
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.effectiveDate, "01/01/2026");
  assert.equal(result.terminationDate, "12/31/2026");
  assert.equal(result.relationshipToSubscriber, "Self");
  assert.equal(result.planType, "SUREST PPO");
  assert.equal(result.insuranceType, "Commercial");
  assert.deepEqual(result.benefits, []);
});

test("surest UHC registers the dedicated Waystar portal payer name", () => {
  assert.equal(surestUhcPayer.id, "surest-uhc");
  assert.equal(surestUhcPayer.name, "Surest (UHC)");
  assert.equal(surestUhcPayer.portalPayerName, "Surest (25463)");
  assert.equal(getWaystarPayer("surest-uhc"), surestUhcPayer);
});

test("routes incoming Surest(UHC) and Surest UHC payer names to surest-uhc", () => {
  assert.equal(matchWaystarPayer("Surest(UHC)")?.id, "surest-uhc");
  assert.equal(matchWaystarPayer("Surest UHC")?.id, "surest-uhc");
  assert.equal(matchWaystarPayer("Surest (UHC)")?.id, "surest-uhc");
  assert.equal(matchWaystarPayer("Surest (25463)")?.id, "surest-uhc");

  const routing = routeWaystarRowsByPayer([
    { Payer: "Surest(UHC)", "Member ID": "SUR-123" },
  ]);
  assert.deepEqual(
    routing.batches.map((batch) => [batch.payerId, batch.payerName]),
    [["surest-uhc", "Surest (UHC)"]],
  );
  assert.equal(routing.unsupportedRows.length, 0);
});
