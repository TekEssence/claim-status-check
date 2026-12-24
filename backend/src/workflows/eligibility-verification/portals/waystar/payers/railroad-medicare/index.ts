import type { WaystarPayerHandler } from "../types";
import { medicarePayer } from "../medicare";

const MEDICARE_PART_PATTERN = /\bmedicare\s+part\s+(?:a\s+and\s+b|[ab])\b/i;

function extractMedicarePartFromText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = value.trim().match(MEDICARE_PART_PATTERN);
  return match ? match[0] : undefined;
}

function extractMedicarePartFromBenefitSections(payload: unknown): string | undefined {
  const benefitSections = (payload as {
    healthBenefitPlanCoverage?: { benefitSections?: unknown[] };
  } | null)?.healthBenefitPlanCoverage?.benefitSections;
  if (!Array.isArray(benefitSections)) return undefined;

  for (const section of benefitSections) {
    if (!section || typeof section !== "object") continue;
    const entries = (section as { entries?: unknown[] }).entries;
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      const label = [record.title, record.heading, record.label, record.name]
        .filter((v): v is string => typeof v === "string")
        .join(" ")
        .toLowerCase();
      if (!label.includes("benefit information") && !label.includes("plan information")) continue;

      const candidates: unknown[] = [record.value, record.notes];
      if (Array.isArray(record.values)) candidates.push(...record.values);
      if (Array.isArray(record.rows)) {
        for (const r of record.rows) {
          if (typeof r === "string") candidates.push(r);
          else if (r && typeof r === "object") candidates.push(...Object.values(r as Record<string, unknown>));
        }
      }
      for (const candidate of candidates) {
        const matched = extractMedicarePartFromText(candidate);
        if (matched) return matched;
      }
    }
  }
  return undefined;
}

/**
 * Rail Road Medicare Part B-Palmetto reuses the Medicare Waystar flow
 * while targeting the Rail Road Medicare (Z1073) portal payer.
 */
export const railroadMedicarePayer: WaystarPayerHandler = {
  ...medicarePayer,
  id: "railroad-medicare",
  name: "Rail Road Medicare Part B-Palmetto",
  portalPayerName: "Rail Road Medicare (Z1073)",
  insuranceNameAliases: [
    "rail road medicare part b-palmetto",
    "rail road medicare part b palmetto",
    "railroad medicare part b-palmetto",
    "railroad medicare part b palmetto",
    "rail road medicare",
    "railroad medicare",
  ],
  parseResult(payload, row) {
    const result = medicarePayer.parseResult(payload, row);
    const coverage = (payload as {
      healthBenefitPlanCoverage?: {
        planInformation?: unknown;
        benefitInformation?: unknown;
      };
    } | null)?.healthBenefitPlanCoverage;
    const explicitPlanDescription =
      extractMedicarePartFromText(coverage?.planInformation) ||
      extractMedicarePartFromText(coverage?.benefitInformation) ||
      extractMedicarePartFromBenefitSections(payload) ||
      extractMedicarePartFromText(result.planName) ||
      extractMedicarePartFromText(result.coverageDescription);
    return {
      ...result,
      payerId: "railroad-medicare",
      planType: result.planType || explicitPlanDescription || undefined,
    };
  },
};
