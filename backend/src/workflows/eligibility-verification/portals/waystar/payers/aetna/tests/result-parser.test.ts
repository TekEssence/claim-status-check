import assert from "node:assert/strict";
import test from "node:test";
import { aetnaPayer } from "..";
import { applyWaystarResultDefaults } from "../../../scraper";

test("configures AETNA as a separate Waystar payer", () => {
  assert.equal(aetnaPayer.id, "aetna");
  assert.equal(aetnaPayer.name, "AETNA");
  assert.equal(aetnaPayer.portalPayerName, "Aetna (60054)");
  assert.equal(aetnaPayer.credentialProject, "FL2");
});

test("parses AETNA eligibility independently", () => {
  const result = aetnaPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    patientInformation: { relationshipToSubscriber: "Self" },
    subscriberCoverageInformation: { insuranceType: "Commercial" },
    healthBenefitPlanCoverage: {
      coverageDescription: "Open Choice PPO",
      eligibilityBeginDate: "01/01/2026",
      eligibilityEndDate: "12/31/2026",
      planType: "Preferred Provider Organization (PPO)",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.payerId, "aetna");
  assert.equal(result.coverageStatus, "active");
  assert.equal(result.effectiveDate, "01/01/2026");
  assert.equal(result.terminationDate, "12/31/2026");
  assert.equal(result.insuranceType, "Commercial");
  assert.equal(result.coverageDescription, "Open Choice PPO");
});

test("maps Aetna patient demographics, plan date and optional response fields", () => {
  const result = aetnaPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberInformation: {
      patientName: "TEST MEMBER",
      memberId: "TEST123",
      dateOfBirth: "01/02/1980",
      sex: "F",
    },
    patientInformation: {
      patientName: "TEST MEMBER",
      dateOfBirth: "01/02/1980",
      sex: "F",
      relationshipToSubscriber: "Self",
    },
    subscriberCoverageInformation: {
      planBeginDate: "02/15/2025",
      premiumPaidToDateEnd: "06/30/2026",
    },
    general: {
      primaryCareProvider: "RESPONSE PCP MUST NOT BE USED",
      ipa: "RESPONSE IPA",
    },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.patientName, "TEST MEMBER");
  assert.equal(result.memberId, "TEST123");
  assert.equal(result.dateOfBirth, "01/02/1980");
  assert.equal(result.sex, "F");
  assert.equal(result.planDate, "02/15/2025");
  assert.equal(result.premiumPaidEndDate, "06/30/2026");
  assert.equal(result.ipa, "RESPONSE IPA");
  // Aetna's Primary Care Provider comes from Excel input, not the response.
  assert.equal(result.primaryCareProvider, undefined);
});

test("leaves absent optional Aetna fields blank without fabricating values", () => {
  const result = aetnaPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberInformation: { memberId: "TEST123" },
  }, { originalIndex: 2, raw: {} });

  assert.equal(result.planDate, undefined);
  assert.equal(result.premiumPaidEndDate, undefined);
  assert.equal(result.ipa, undefined);
  assert.equal(result.patientName, undefined);
  assert.equal(result.dateOfBirth, undefined);
  assert.equal(result.sex, undefined);
  assert.equal(result.primaryCareProvider, undefined);
});

test("uses the Excel provider for Aetna Primary Care Provider without changing IPA", () => {
  const parsed = aetnaPayer.parseResult({
    overallStatus: "ACTIVE COVERAGE",
    subscriberCoverageInformation: { insuranceType: "Commercial" },
    general: { primaryCareProvider: "RESPONSE PCP", ipa: "RESPONSE IPA" },
  }, { originalIndex: 2, raw: { Provider: "EXCEL PROVIDER NAME" } });

  const result = applyWaystarResultDefaults(parsed, {
    originalIndex: 2,
    raw: { Provider: "EXCEL PROVIDER NAME" },
  }, { excelProviderName: "EXCEL PROVIDER NAME" });

  assert.equal(result.primaryCareProvider, "EXCEL PROVIDER NAME");
  assert.equal(result.ipa, "RESPONSE IPA");
  assert.notEqual(result.ipa, result.primaryCareProvider);
});

test("falls back to the credential provider when the row has no provider column", () => {
  const parsed = aetnaPayer.parseResult({ overallStatus: "ACTIVE COVERAGE" }, {
    originalIndex: 2,
    raw: {},
  });
  const result = applyWaystarResultDefaults(parsed, { originalIndex: 2, raw: {} }, {
    excelProviderName: "CREDENTIAL PROVIDER NAME",
  });

  assert.equal(result.primaryCareProvider, "CREDENTIAL PROVIDER NAME");
  assert.equal(result.ipa, undefined);
});
