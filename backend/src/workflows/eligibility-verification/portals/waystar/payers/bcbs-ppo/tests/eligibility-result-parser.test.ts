import assert from "node:assert/strict";
import test from "node:test";
import { parseWaystarEligibilityResult, selectProfessionalOfficeBenefits } from "../../eligibility-result-parser";

test("parses inactive Health Benefit Plan Coverage values", () => {
  const result = parseWaystarEligibilityResult(
    {
      healthBenefitPlanCoverage: {
        planType: "Preferred Provider Organization (PPO)",
        planStatus: "INACTIVE",
        coverageDescription: "PREFERRED PROVIDER OPTION MEDICAL",
        eligibilityBeginDate: "03/01/2023",
        eligibilityEndDate: "04/30/2024",
      },
    },
    {
      originalIndex: 2,
      raw: {},
    },
    "bcbs-ppo",
  );

  assert.equal(result.coverageStatus, "inactive");
  assert.equal(result.planType, "PPO");
  assert.equal(result.planName, "PREFERRED PROVIDER OPTION MEDICAL");
  assert.equal(result.planStatus, "INACTIVE");
  assert.equal(result.effectiveDate, "03/01/2023");
  assert.equal(result.terminationDate, "04/30/2024");
  assert.deepEqual(result.benefits, [
    {
      serviceType: "30 - Health Benefit Plan Coverage",
      coverageStatus: "inactive",
      notes: "INACTIVE",
    },
  ]);
});

test("extracts BCBS active subscriber and coverage fields", () => {
  const result = parseWaystarEligibilityResult({
    subscriberInformation: {
      patientName: "Jane Doe",
      address: "1 Main St, Austin, TX",
      memberId: "ABC123",
      dateOfBirth: "01/02/1980",
      sex: "Female",
    },
    subscriberCoverageInformation: {
      groupNumber: "G100",
      planDate: "01/01/2026 - 12/31/2026",
      premiumPaidToDateEnd: "07/31/2026",
      insuranceType: "HMO",
    },
    general: { primaryCareProvider: "Dr Smith" },
    healthBenefitPlanCoverage: {
      planType: "Health Maintenance Organization (HMO)",
      planStatus: "ACTIVE",
      coverageDescription: "incorrect fallback",
      general: { coverageDescription: "BLUE ADVANTAGE PLUS MEDICAL" },
    },
  }, { originalIndex: 3, raw: {} }, "bcbs-ppo");

  assert.equal(result.patientName, undefined);
  assert.equal(result.memberId, undefined);
  assert.equal(result.groupNumber, "G100");
  assert.equal(result.planDate, "01/01/2026 - 12/31/2026");
  assert.equal(result.premiumPaidEndDate, "07/31/2026");
  assert.equal(result.insuranceType, "HMO");
  assert.equal(result.primaryCareProvider, "Dr Smith");
  assert.equal(result.coverageDescription, "BLUE ADVANTAGE PLUS MEDICAL");
});

test("uses the available Waystar sections when Health Benefit Plan Coverage is absent", () => {
  const result = parseWaystarEligibilityResult({
    overallStatus: "ACTIVE",
    sectionStatuses: [
      { title: "Professional Office Visit", status: "ACTIVE" },
      { title: "Chiropractic", status: "ACTIVE" },
    ],
  }, { originalIndex: 4, raw: {} }, "bcbs-ppo");

  assert.equal(result.coverageStatus, "active");
  assert.equal(result.planStatus, "ACTIVE");
  assert.equal(result.planName, "Professional Office Visit, Chiropractic");
  assert.deepEqual(result.benefits, [
    {
      serviceType: "Professional Office Visit",
      coverageStatus: "active",
      notes: "ACTIVE",
    },
    {
      serviceType: "Chiropractic",
      coverageStatus: "active",
      notes: "ACTIVE",
    },
  ]);
});

test("selects highest office coinsurance and specialty-qualified copay from Individual Coverage", () => {
  const result = selectProfessionalOfficeBenefits([
    {
      network: "Out of Network",
      coverageLevel: "Family Coverage",
      entries: [{ type: "Co Insurance", value: "100%", placeOfService: "Office" }],
    },
    {
      network: "Out of Network",
      coverageLevel: "Individual Coverage",
      entries: [
        { type: "Co Insurance", value: "0%", placeOfService: "Office" },
        { type: "Co Insurance", value: "50%", placeOfService: "Office" },
        { type: "Co Insurance", value: "100%", placeOfService: "Office" },
        { type: "Co Insurance", value: "200%", placeOfService: "Unknown" },
        { type: "Copay", value: "$20", includedProviderSpecialties: "Primary Care" },
        { type: "Copay", value: "$50", includedProviderSpecialties: "Specialist" },
        { type: "Copay", value: "$90", includedProviderSpecialties: "Unknown" },
      ],
    },
  ]);

  assert.equal(result.inOutNetwork, "OON");
  assert.equal(result.coinsurance, "100%");
  assert.equal(result.copay, "$50");
});

test("calculates deductible met and OOP met using office calendar-year and remaining values", () => {
  const result = selectProfessionalOfficeBenefits([{
    network: "In Network",
    coverageLevel: "Individual Coverage",
    entries: [
      { type: "Deductible", value: "$100 Calendar Year", placeOfService: "Office" },
      { type: "Deductible", value: "$50 Remaining", placeOfService: "Office" },
      { type: "Deductible", value: "$500 Calendar Year", placeOfService: "Unknown" },
      { type: "Out of Pocket", value: "$2,000", period: "Calendar Year", placeOfService: "Office" },
      { type: "Out of Pocket", value: "$750", period: "Remaining", placeOfService: "Office" },
    ],
  }]);

  assert.equal(result.inOutNetwork, "INN");
  assert.equal(result.deductible, "$100");
  assert.equal(result.deductibleMet, "$50");
  assert.equal(result.outOfPocket, "$2,000");
  assert.equal(result.outOfPocketMet, "$1,250");
});

test("prefers In Network when professional office contains both networks", () => {
  const result = selectProfessionalOfficeBenefits([
    {
      network: "Out of Network",
      coverageLevel: "Individual Coverage",
      entries: [{ type: "Co-Insurance", value: "80%", placeOfService: "Office" }],
    },
    {
      network: "In Network",
      coverageLevel: "Individual Coverage",
      entries: [
        { type: "Co-Insurance", value: "20%", placeOfService: "Office" },
        { type: "Co-Payment", value: "$35.00 Visit", payerNote: "SPECIALIST" },
      ],
    },
  ]);

  assert.equal(result.inOutNetwork, "INN");
  assert.equal(result.coinsurance, "20%");
  assert.equal(result.copay, "$35");
});

test("uses only OON when it is the sole professional office network", () => {
  const result = selectProfessionalOfficeBenefits([{
    network: "Out of Network",
    coverageLevel: "Individual Coverage",
    entries: [{ type: "Coinsurance", value: "40%", placeOfService: "Office" }],
  }]);

  assert.equal(result.inOutNetwork, "OON");
  assert.equal(result.coinsurance, "40%");
});

test("extracts benefits when Waystar omits the Individual Coverage label and place of service", () => {
  const result = selectProfessionalOfficeBenefits([{
    network: "In Network",
    entries: [
      { type: "Co-Insurance", value: "20%" },
      { type: "Co-Payment", value: "$40" },
    ],
  }], [{
    network: "In Network",
    entries: [
      { type: "Deductible", value: "$1,000 Calendar Year" },
      { type: "Deductible", value: "$250 Remaining" },
      { type: "Out of Pocket", value: "$5,000 Calendar Year" },
      { type: "Out of Pocket", value: "$1,200 Remaining" },
    ],
  }]);

  assert.equal(result.coinsurance, "20%");
  assert.equal(result.copay, "$40");
  assert.equal(result.deductible, "$1,000");
  assert.equal(result.deductibleMet, "$750");
  assert.equal(result.outOfPocket, "$5,000");
  assert.equal(result.outOfPocketMet, "$3,800");
  assert.equal(result.inOutNetwork, "INN");
});

test("falls back field-by-field to Health Benefit Plan Coverage benefits", () => {
  const result = selectProfessionalOfficeBenefits(undefined, [{
    network: "In Network",
    coverageLevel: "Individual Coverage",
    entries: [
      { type: "Co-Insurance", value: "25%" },
      { type: "Co-Payment", value: "$45" },
      { type: "Deductible", value: "$2,000 Calendar Year" },
      { type: "Deductible", value: "$500 Remaining" },
      { type: "Out of Pocket (Stop Loss)", value: "$6,000 Calendar Year" },
      { type: "Out of Pocket (Stop Loss)", value: "$2,000 Remaining" },
    ],
  }]);

  assert.equal(result.coinsurance, "25%");
  assert.equal(result.copay, "$45");
  assert.equal(result.deductible, "$2,000");
  assert.equal(result.deductibleMet, "$1,500");
  assert.equal(result.outOfPocket, "$6,000");
  assert.equal(result.outOfPocketMet, "$4,000");
  assert.equal(result.inOutNetwork, "INN");
});
test("prioritizes Health Benefit values and outputs only a Specialist payer-note marker", () => {
  const result = selectProfessionalOfficeBenefits(
    [{
      network: "Out of Network",
      coverageLevel: "Individual Coverage",
      entries: [
        { type: "Co-Insurance", value: "40%", payerNote: "general office" },
        { type: "Co-Payment", value: "$80", payerNote: "general office" },
        { type: "Deductible", value: "$4,000 Calendar Year" },
        { type: "Out of Pocket", value: "$9,000 Calendar Year" },
      ],
    }],
    [{
      network: "In Network",
      coverageLevel: "Individual Coverage",
      entries: [
        { type: "Co-Insurance", value: "20%", payerNote: "Specialist services" },
        { type: "Co-Payment", value: "$45", payerNote: "Specialist office visit" },
        { type: "Deductible", value: "$2,000 Calendar Year" },
        { type: "Deductible", value: "$500 Remaining" },
        { type: "Out of Pocket", value: "$6,000 Calendar Year" },
        { type: "Out of Pocket", value: "$2,000 Remaining" },
      ],
    }],
  );

  assert.equal(result.coinsurance, "20%");
  assert.equal(result.copay, "$45");
  assert.equal(result.deductible, "$2,000");
  assert.equal(result.outOfPocket, "$6,000");
  assert.equal(result.inOutNetwork, "INN");
  assert.equal(result.specialistPayerNote, "Specialist");
});

test("leaves the payer-note output blank when selected benefit notes do not say specialist", () => {
  const result = selectProfessionalOfficeBenefits(undefined, [{
    network: "In Network",
    entries: [{ type: "Co-Payment", value: "$25", payerNote: "Primary care only" }],
  }]);

  assert.equal(result.copay, "$25");
  assert.equal(result.specialistPayerNote, undefined);
});
test("maps payer failures and subscriber-not-found outcomes to error instead of unknown", () => {
  const failed = parseWaystarEligibilityResult(
    { overallStatus: "Failed at Payer" },
    { originalIndex: 4, raw: {} },
    "bcbs-ppo",
  );
  const notFound = parseWaystarEligibilityResult(
    { overallStatus: "Subscriber Not Found" },
    { originalIndex: 5, raw: {} },
    "bcbs-ppo",
  );

  assert.equal(failed.coverageStatus, "error");
  assert.equal(notFound.coverageStatus, "error");
});
test("falls back to In Network Health Benefit Plan Coverage deductible and OOP", () => {
  const result = selectProfessionalOfficeBenefits(
    [{
      network: "In Network",
      coverageLevel: "Individual Coverage",
      entries: [{ type: "Co-Insurance", value: "20%", placeOfService: "Office" }],
    }],
    [
      {
        network: "Out of Network",
        coverageLevel: "Individual Coverage",
        entries: [
          { type: "Deductible", value: "$9,000", period: "Calendar Year" },
          { type: "Deductible", value: "$8,000", period: "Remaining" },
        ],
      },
      {
        network: "In Network",
        coverageLevel: "Individual Coverage",
        entries: [
          { type: "Deductible", value: "$1,000", period: "Calendar Year" },
          { type: "Deductible", value: "$400", period: "Remaining" },
          { type: "Out of Pocket", value: "$5,000", period: "Calendar Year" },
          { type: "Out of Pocket", value: "$1,500", period: "Remaining" },
        ],
      },
    ],
  );

  assert.equal(result.deductible, "$1,000");
  assert.equal(result.deductibleMet, "$600");
  assert.equal(result.outOfPocket, "$5,000");
  assert.equal(result.outOfPocketMet, "$3,500");
});
test("uses dependent Patient Information while retaining the subscriber member ID", () => {
  const result = parseWaystarEligibilityResult({
    overallStatus: "Active Coverage",
    subscriberInformation: {
      patientName: "Subscriber Name",
      memberId: "SUB-100",
      dateOfBirth: "01/01/1980",
    },
    patientInformation: {
      patientName: "Dependent Member",
      dateOfBirth: "01/02/2010",
      sex: "Female",
      relationshipToSubscriber: "Child",
    },
  }, { originalIndex: 5, raw: {} }, "bcbs-ppo");

  assert.equal(result.memberId, undefined);
  assert.equal(result.patientName, undefined);
  assert.equal(result.dateOfBirth, undefined);
  assert.equal(result.sex, undefined);
  assert.equal(result.relationshipToSubscriber, "Child");
});

test("extracts effectiveDate using Eligibility Begin Date > Plan Date > Plan Begin Date priority", () => {
  const row = { originalIndex: 6, raw: {} };

  const allThree = parseWaystarEligibilityResult({
    overallStatus: "Active Coverage",
    healthBenefitPlanCoverage: { eligibilityBeginDate: "01/01/2026", eligibilityEndDate: "12/31/2026" },
    subscriberCoverageInformation: { planDate: "02/01/2026 to 11/30/2026", planBeginDate: "03/01/2026" },
  }, row, "bcbs-ppo");
  assert.equal(allThree.effectiveDate, "01/01/2026");
  assert.equal(allThree.terminationDate, "12/31/2026");

  const planDateFallback = parseWaystarEligibilityResult({
    overallStatus: "Active Coverage",
    healthBenefitPlanCoverage: { eligibilityBeginDate: "" },
    subscriberCoverageInformation: { planDate: "02/01/2026 to 11/30/2026", planBeginDate: "03/01/2026" },
  }, row, "bcbs-ppo");
  assert.equal(planDateFallback.effectiveDate, "02/01/2026");
  assert.equal(planDateFallback.terminationDate, "11/30/2026");

  const planBeginDateFallback = parseWaystarEligibilityResult({
    overallStatus: "Active Coverage",
    healthBenefitPlanCoverage: {},
    subscriberCoverageInformation: { planDate: "", planBeginDate: "03/01/2026" },
  }, row, "bcbs-of-al");
  assert.equal(planBeginDateFallback.effectiveDate, "03/01/2026");
  assert.equal(planBeginDateFallback.terminationDate, undefined);

  const allMissing = parseWaystarEligibilityResult({
    overallStatus: "Active Coverage",
    healthBenefitPlanCoverage: { eligibilityBeginDate: null },
    subscriberCoverageInformation: { planDate: undefined, planBeginDate: "   " },
  }, row, "bcbs-of-al");
  assert.equal(allMissing.effectiveDate, undefined);
});

test("preserves av-med effectiveDate priority", () => {
  const result = parseWaystarEligibilityResult({
    overallStatus: "Active Coverage",
    healthBenefitPlanCoverage: { benefitBeginDate: "04/01/2026", eligibilityBeginDate: "01/01/2026" },
    subscriberCoverageInformation: { planDate: "02/01/2026 to 11/30/2026", planBeginDate: "03/01/2026" },
  }, { originalIndex: 7, raw: {} }, "av-med");

  assert.equal(result.effectiveDate, "04/01/2026");
});
