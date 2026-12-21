import { UnknownPortalError } from "../../../../core/errors";
import { aetnaMedicarePpoPayer } from "./payers/aetna-medicare-ppo";
import { aetnaMeritainPayer } from "./payers/aetna-meritain";
import {
  aetnaLifeInsurancePayer,
  aetnaMedicarePayer,
  aetnaOpenAccessPayer,
  aetnaPayer,
  aetnaPosPayer,
} from "./payers/aetna";
import { aarpMedicareCompletePayer } from "./payers/aarp-medicare-complete";
import { unitedHealthcareAllStatesPayer } from "./payers/united-healthcare-all-states";
import { goldenRuleUhcPayer } from "./payers/golden-rule-uhc";
import { surestUhcPayer } from "./payers/surest-uhc";
import { unitedHealthcarePayer } from "./payers/united-healthcare-all-states/united-healthcare";
import { usHealthGroupUhcPayer } from "./payers/united-healthcare-all-states/us-health-group-uhc";
import { amerigroupWellpointPayer } from "./payers/amerigroup";
import { bayCarePlusMedicareAdvantagePayer } from "./payers/baycare-plus-medicare-advantage";
import { bcbsPpoPayer } from "./payers/bcbs-ppo";
import { floridaBluePpoPayer } from "./payers/florida-blue-ppo";
import { cignaOpenAccessPlusPayer } from "./payers/cigna-open-access-plus";
import { cignaHealthcarePpoPayer } from "./payers/cigna-healthcare-ppo";
import { medicarePayer } from "./payers/medicare";
import { railroadMedicarePayer } from "./payers/railroad-medicare";
import { avMedPayer } from "./payers/av-med";
import { humanaMedicarePpoPayer } from "./payers/humana-medicare-ppo";
import { umrPayer } from "./payers/umr";
import { webtpaPayer } from "./payers/webtpa";
import { tricarePayer } from "./payers/tricare";
import { bcbsOfAlPayer } from "./payers/bcbs-of-al";
import { marpaiPayer } from "./payers/marpai";
import { curativeFirstHealthPayer } from "./payers/curative-first-health";
import { champVAPayer } from "./payers/champva";
import { freedomHealthcarePayer } from "./payers/freedom-healthcare";
import type { WaystarPayerHandler } from "./payers/types";
import { medRevenueBlueShieldPayer } from "./payers/blue-shield";
import { medRevenueScanPayer } from "./payers/scan";
import { parseWaystarEligibilityResult } from "./payers/eligibility-result-parser";
import { applyMedRevenueUhcOtherCoverage } from "./payers/united-healthcare-all-states/medrevenue-other-coverage";
import { blueCareHmoPayer } from "./payers/blue-care-hmo";
import { luminareHealthPayer } from "./payers/luminare-health";
import { medisharePayer } from "./payers/medishare";
import { nyshipEmpirePlanPayer } from "./payers/nyship-empire-plan";
import { emblemHealthPayer } from "./payers/emblem-health";
import { priorityHealthPayer } from "./payers/priority-health";
import { healthscopePayer } from "./payers/healthscope";
import { freedomLifeInsurancePayer } from "./payers/freedom-life-insurance";
export const waystarPayerRegistry = {
  medicare: medicarePayer,
  "railroad-medicare": railroadMedicarePayer,
  "av-med": avMedPayer,
  "humana-medicare-ppo": humanaMedicarePpoPayer,
  "aetna-medicare-ppo": aetnaMedicarePpoPayer,
  "aetna-medicare": aetnaMedicarePayer,
  "aetna-meritain": aetnaMeritainPayer,
  aetna: aetnaPayer,
  "aetna-open-access": aetnaOpenAccessPayer,
  "aetna-life-insurance": aetnaLifeInsurancePayer,
  "aetna-pos": aetnaPosPayer,
  "aarp-medicare-complete": aarpMedicareCompletePayer,
  "united-healthcare": unitedHealthcarePayer,
  "us-health-group-uhc": usHealthGroupUhcPayer,
  "united-healthcare-all-states": unitedHealthcareAllStatesPayer,
  "golden-rule-uhc": goldenRuleUhcPayer,
  "surest-uhc": surestUhcPayer,
  "amerigroup-wellpoint": amerigroupWellpointPayer,
  "baycare-plus-medicare-advantage": bayCarePlusMedicareAdvantagePayer,
  "bcbs-ppo": bcbsPpoPayer,
  "florida-blue-ppo": floridaBluePpoPayer,
  "cigna-open-access-plus": cignaOpenAccessPlusPayer,
  "cigna-healthcare-ppo": cignaHealthcarePpoPayer,
  "blue-care-hmo": blueCareHmoPayer,
  "luminare-health": luminareHealthPayer,
  medishare: medisharePayer,
  "nyship-empire-plan": nyshipEmpirePlanPayer,
  "emblem-health": emblemHealthPayer,
  "priority-health": priorityHealthPayer,
  healthscope: healthscopePayer,
  "freedom-life-insurance": freedomLifeInsurancePayer,
  umr: umrPayer,
  webtpa: webtpaPayer,
  "bcbs-blue-choice": bcbsPpoPayer,
  "humana-hmo-premier-open-access": humanaMedicarePpoPayer,
  tricare: tricarePayer,
  "bcbs-of-al": bcbsOfAlPayer,
  marpai: marpaiPayer,
  "curative-first-health": curativeFirstHealthPayer,
  champva: champVAPayer,
  "freedom-healthcare": freedomHealthcarePayer,
} satisfies Record<string, WaystarPayerHandler>;

export function getWaystarPayer(payerId: string, projectId?: string): WaystarPayerHandler {
  if (projectId === "medrevenue" && payerId === "cigna-open-access-plus") return {
    ...cignaOpenAccessPlusPayer,
    credentialProject: undefined,
    parseResult(payload, row) {
      const source = payload as { subscriberCoverageInformation?: { planBeginDate?: unknown } } | null;
      const planBeginDate = source?.subscriberCoverageInformation?.planBeginDate;
      return {
        ...cignaOpenAccessPlusPayer.parseResult(payload, row),
        planDate: typeof planBeginDate === "string" ? planBeginDate.trim() || undefined : undefined,
      };
    },
  };
  if (projectId === "medrevenue" && payerId === "umr") return {
    ...umrPayer,
    parseResult(payload, row) {
      const source = payload as {
        healthBenefitPlanCoverage?: { benefitBeginDate?: unknown };
        exactResponseDates?: { benefitBeginDate?: unknown; planBeginDate?: unknown };
        subscriberCoverageInformation?: { planBeginDate?: unknown };
      } | null;
      const dateValue = (value: unknown) => typeof value === "string" ? value.trim() || undefined : undefined;
      return {
        ...umrPayer.parseResult(payload, row),
        effectiveDate: dateValue(source?.exactResponseDates?.benefitBeginDate),
        planDate: dateValue(source?.subscriberCoverageInformation?.planBeginDate) || dateValue(source?.exactResponseDates?.planBeginDate),
      };
    },
  };
  if (projectId === "medrevenue" && (payerId === "aetna" || payerId === "aetna-open-access")) {
    const basePayer = payerId === "aetna" ? aetnaPayer : aetnaOpenAccessPayer;
    return {
      ...basePayer,
      credentialProject: undefined,
      parseResult(payload, row) {
        const source = payload as {
          exactResponseDates?: { eligibilityBeginDate?: unknown; planBeginDate?: unknown };
          subscriberCoverageInformation?: { planBeginDate?: unknown };
        } | null;
        const dateValue = (value: unknown) => typeof value === "string" ? value.trim() || undefined : undefined;
        const base = basePayer.parseResult(payload, row);
        // MedRevenue Aetna dates come only from the exact response dates.
        // Do not fall back to request/other coverage dates.
        return {
          ...base,
          effectiveDate: dateValue(source?.exactResponseDates?.eligibilityBeginDate),
          planDate: dateValue(source?.subscriberCoverageInformation?.planBeginDate) ||
            dateValue(source?.exactResponseDates?.planBeginDate),
        };
      },
    };
  }
  if (projectId === "medrevenue" && payerId === "scan") return medRevenueScanPayer;
  // Keep this payer out of the shared name matcher and Minimax registry.
  if (projectId === "medrevenue" && payerId === "blue-shield") return medRevenueBlueShieldPayer;
  if (projectId === "medrevenue" && payerId === "united-healthcare-all-states") {
    return {
      ...unitedHealthcareAllStatesPayer,
      name: "UHC",
      requiredFields: ["memberId", "dateOfBirth"],
      portalPayerName: "UHC (87726)",
      insuranceNameAliases: [...unitedHealthcareAllStatesPayer.insuranceNameAliases, "UHC", "UnitedHealthcare", "United Health Care"],
      parseResult(payload, row) {
        // Preserve MedRevenue's Plan Date and response metadata alongside the
        // established UHC coverage mapping. The Minimax parser is unchanged.
        return applyMedRevenueUhcOtherCoverage({
          ...parseWaystarEligibilityResult(payload, row, "united-healthcare-all-states"),
          ...unitedHealthcareAllStatesPayer.parseResult(payload, row),
        });
      },
    };
  }
  const payer = waystarPayerRegistry[payerId as keyof typeof waystarPayerRegistry];
  if (!payer) {
    throw new UnknownPortalError(`waystar/${payerId}`);
  }
  return payer;
}

export function matchWaystarPayer(insuranceName: string): WaystarPayerHandler | null {
  const normalizedName = normalizeLookupValue(insuranceName);
  if (!normalizedName) return null;

const payers = Object.values(waystarPayerRegistry);
  const exact = payers.find((payer) =>
    [payer.id, payer.name, payer.portalPayerName, ...payer.insuranceNameAliases]
      .map(normalizeLookupValue)
      .includes(normalizedName)
  );
  if (exact) return exact;

  return payers.find((payer) =>
    payer.insuranceNameAliases.some((alias) => {
      const normalizedAlias = normalizeLookupValue(alias);
      return normalizedName.startsWith(`${normalizedAlias} `) ||
        normalizedName.endsWith(` ${normalizedAlias}`) ||
        normalizedName.includes(` ${normalizedAlias} `);
    }),
  ) ?? null;
}

export function matchWaystarPayerByPortalName(portalPayerName: string): WaystarPayerHandler | null {
  const normalizedPortalName = normalizeLookupValue(portalPayerName);
  if (!normalizedPortalName) return null;

  return Object.values(waystarPayerRegistry).find((payer) =>
    [payer.portalPayerName, ...(payer.portalPayerNameAliases ?? [])].some((candidate) => {
      const registeredPortalName = normalizeLookupValue(candidate);
      return registeredPortalName === normalizedPortalName ||
        registeredPortalName.startsWith(`${normalizedPortalName} `) ||
        normalizedPortalName.startsWith(`${registeredPortalName} `);
    })
  ) ?? null;
}

function normalizeLookupValue(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}


