import type { WaystarPayerHandler } from "../types";
import { parseWaystarEligibilityResult } from "../eligibility-result-parser";

export const aetnaPayer: WaystarPayerHandler = {
  id: "aetna",
  name: "AETNA",
  portalPayerName: "Aetna (60054)",
  insuranceNameAliases: ["aetna", "aetna insurance", "aetna health plans", "aetna open access manage choice", "Meritain Health", "Meritain Healthcare", "Aetna Meritain"],
  credentialProject: "FL2",
  requiredFields: ["memberId", "patientFirstName", "patientLastName", "dateOfBirth"],
  parseResult(payload, row) {
    const result = parseWaystarEligibilityResult(payload, row, "aetna", true);
    // The Aetna portal card is not the member's Primary Care Provider source.
    // The runner fills this from Excel provider input instead.
    return { ...result, primaryCareProvider: undefined };
  },
};

function createAetnaVariantPayer(
  id: string,
  name: string,
  insuranceNameAliases: string[],
): WaystarPayerHandler {
  return {
    ...aetnaPayer,
    id,
    name,
    portalPayerName: "Aetna (60054)",
    insuranceNameAliases,
    parseResult(payload, row) {
      return { ...aetnaPayer.parseResult(payload, row), payerId: id };
    },
  };
}

export const aetnaOpenAccessPayer = createAetnaVariantPayer(
  "aetna-open-access",
  "Aetna Open Access",
  ["aetna open access", "aetna open access plan"],
);

export const aetnaPosPayer = createAetnaVariantPayer(
  "aetna-pos",
  "AETNA POS",
  ["aetna pos", "aetna pos plan"],
);

export const aetnaLifeInsurancePayer = createAetnaVariantPayer(
  "aetna-life-insurance",
  "Aetna Life Insurance Company",
  ["aetna life insurance company", "aetna life insurance", "aetna life"],
);

export const aetnaMedicarePayer = createAetnaVariantPayer(
  "aetna-medicare",
  "Aetna Medicare",
  ["aetna medicare"],
);
