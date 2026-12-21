import type {
  EligibilityInputRow,
  EligibilityResult,
} from "../../../types";

export interface WaystarPayerHandler {
  id: string;
  name: string;
  portalPayerName: string;
  portalPayerNameAliases?: string[];
  insuranceNameAliases: string[];
  credentialProject?: string;
  requiredFields: string[];
  serviceTypeCode?: string;
  patientLookupCode?: string;
  parseResult(payload: unknown, row: EligibilityInputRow): EligibilityResult;
}
