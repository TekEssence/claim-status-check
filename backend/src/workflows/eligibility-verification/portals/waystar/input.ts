import * as XLSX from "xlsx";
import type {
  EligibilityInputRow,
  EligibilityPayerBatch,
} from "../../types";
import {
  getWaystarPayer,
  matchWaystarPayer,
  matchWaystarPayerByPortalName,
} from "./payer-registry";
import type { WaystarPayerHandler } from "./payers/types";
import type { WaystarProjectConfig } from "./config/projects";

export const INSURANCE_HEADER_ALIASES = [
  "primary insurance name",
  "primary insurance",
  "primary insurance payer",
  "primary insurance payer state",
  "payer",
  "payer name",
  "payer state",
  "insurance name",
  "insurance payer",
  "insurance payer state",
  "insurance",
] as const;

const MEMBER_ID_HEADER_ALIASES = [
  "member id",
  "id",
  "member number",
  "member no",
  "member #",
  "subscriber id",
  "subscriber number",
  "subscriber no",
  "subscriber #",
  "primary ins subscriber no",
  "primary insurance subscriber no",
  "policy number",
  "policy no",
  "policy id",
  "insurance id",
  "medicare id",
] as const;

const SUBSCRIBER_ID_HEADER_ALIASES = [
  "subscriber id",
  "subscriber number",
  "subscriber no",
  "subscriber #",
  "primary ins subscriber no",
  "primary insurance subscriber no",
  "member id",
  "member number",
  "member no",
] as const;

const FIRST_NAME_HEADER_ALIASES = [
  "patient first name",
  "patient f name",
  "first name",
  "pat f name",
  "pat first name",
  "patient fname",
  "patient fname initial",
  "member first name",
  "subscriber first name",
  "fname",
] as const;

const LAST_NAME_HEADER_ALIASES = [
  "patient last name",
  "patient l name",
  "last name",
  "pat l name",
  "pat last name",
  "patient lname",
  "member last name",
  "subscriber last name",
  "lname",
] as const;

const FULL_NAME_HEADER_ALIASES = [
  "patient name",
  "member name",
  "subscriber name",
  "patient full name",
  "member full name",
  "subscriber full name",
  "patient",
] as const;

const RELATIONSHIP_HEADER_ALIASES = [
  "relationship to subscriber",
  "patient relationship to subscriber",
  "relationship",
  "patient relationship",
  "relation to subscriber",
] as const;
const DATE_OF_BIRTH_HEADER_ALIASES = [
  "date of birth",
  "dob",
  "pat birthdate",
  "patient birthdate",
  "patient dob",
  "patient date of birth",
  "member dob",
  "subscriber dob",
  "birth date",
  "birthdate",
] as const;

const DATE_OF_SERVICE_HEADER_ALIASES = [
  "date of service",
  "dos",
  "date",
  "service date",
] as const;

const SERVICE_TYPE_HEADER_ALIASES = [
  "service type",
  "service type code",
  "service type codes",
] as const;

export const BCBS_PAYER_MAPPINGS_SHEET = "BCBS_Payer_Mappings";
export const WAYSTAR_PAYER_MAPPINGS_SHEET = "Waystar_Payer_Mappings";
export const PAYER_MAPPINGS_SHEET = "Payer_Mappings";

export type WaystarPayerPortalMapping = {
  inputInsurancePayerState: string;
  payerPortal: string;
};

export type WaystarWorkbookRouting = {
  payerHeader: string;
  batches: EligibilityPayerBatch[];
  unsupportedRows: Array<{
    rowIndex: number;
    insuranceName: string;
  }>;
  totalRows: number;
};

export type WaystarRoutingOptions = {
  payerMappings?: WaystarPayerPortalMapping[];
  projectConfig?: WaystarProjectConfig;
};

export async function readWaystarEligibilityWorkbook(
  file: File,
  payerMappingFile?: File,
  projectConfig?: WaystarProjectConfig,
): Promise<WaystarWorkbookRouting> {
  const workbook = XLSX.read(await file.arrayBuffer(), { type: "array" });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error("The eligibility workbook does not contain a worksheet.");

  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: "",
    raw: false,
  });
  const inputMappings = readWaystarPayerMappings(workbook);
  const credentialMappings = payerMappingFile
    ? readWaystarPayerMappings(XLSX.read(await payerMappingFile.arrayBuffer(), { type: "array" }))
    : [];
  return routeWaystarRowsByPayer(rows, {
    payerMappings: [
      ...(credentialMappings.length > 0 ? credentialMappings : inputMappings),
      ...projectPayerMappings(projectConfig),
    ],
    projectConfig,
  });
}

export function routeWaystarRowsByPayer(
  rows: Record<string, unknown>[],
  options: WaystarRoutingOptions = {},
): WaystarWorkbookRouting {
  if (rows.length === 0) throw new Error("The eligibility workbook is empty.");

  const headers = Object.keys(rows[0]);
  const isMedRevenue = options.projectConfig?.id === "medrevenue";
  // Mixed MedRevenue exports may also contain generic payer/patient ID columns.
  // Prefer the primary coverage columns regardless of their spreadsheet order.
  const primaryInsuranceHeader = isMedRevenue
    ? findPreferredHeader(headers, ["primary insurance name", "primary insurance", "primary insurance payer", "primary insurance payer state"])
    : undefined;
  const memberIdHeader = isMedRevenue
    ? findPreferredHeader(headers, MEMBER_ID_HEADER_ALIASES.filter((alias) => alias !== "id"))
    : undefined;
  const payerHeader = primaryInsuranceHeader ?? findInsuranceHeader(
    Object.keys(rows[0]),
    options.projectConfig?.inputColumnMappings?.insuranceName,
  );
  if (!payerHeader) {
    throw new Error(
      `Missing payer column. Add one of: ${INSURANCE_HEADER_ALIASES.join(", ")}.`,
    );
  }

  const groupedRows = new Map<string, EligibilityPayerBatch>();
  const unsupportedRows: WaystarWorkbookRouting["unsupportedRows"] = [];

  rows.forEach((raw, index) => {
    const rowIndex = index + 2;
    const insuranceName = asText(raw[payerHeader]);
    const memberId = memberIdHeader
      ? asText(raw[memberIdHeader]) || undefined
      : findValue(raw, projectAliases(options.projectConfig, "memberId", MEMBER_ID_HEADER_ALIASES));
    const projectPayerId = matchProjectPayerRoutingRule(insuranceName, memberId, options.projectConfig);
    const payer = projectPayerId
      ? getWaystarPayer(projectPayerId, options.projectConfig?.id)
      : resolveWaystarPayer(insuranceName, options.payerMappings);
    const enabledForProject = payer ? isPayerEnabledForProject(payer.id, options.projectConfig) : false;
    const allowedByRoutingRules = payer ? isPayerAllowedByProjectRoutingRules(payer.id, insuranceName, memberId, options.projectConfig) : false;
    const isTargetUhcDebug = normalizeHeader(insuranceName) === "united healthcare";
    if (isTargetUhcDebug) {
      const failedCondition = !payer
        ? "!payer"
        : !enabledForProject
          ? "!isPayerEnabledForProject"
          : !allowedByRoutingRules
            ? "!isPayerAllowedByProjectRoutingRules"
            : "none";
      console.info(`[waystar-uhc-diag] row ${JSON.stringify({
        rowIndex,
        projectId: options.projectConfig?.id ?? "default",
        insuranceName,
        normalizedInsuranceName: normalizeHeader(insuranceName),
        projectPayerId: projectPayerId ?? null,
        resolvedPayerId: payer?.id ?? null,
        failedCondition,
      })}`);
    }
    if (!payer || !enabledForProject || !allowedByRoutingRules) {
      unsupportedRows.push({ rowIndex, insuranceName });
      return;
    }

    const subscriberId = findValue(raw, projectAliases(options.projectConfig, "subscriberId", SUBSCRIBER_ID_HEADER_ALIASES)) || memberId;
    const parsedName = resolvePatientName(raw, options.projectConfig);

    const eligibilityRow: EligibilityInputRow = {
      originalIndex: rowIndex,
      memberId,
      subscriberId,
      patientFirstName: parsedName.firstName,
      patientLastName: parsedName.lastName,
      relationshipToSubscriber: findValue(raw, projectAliases(options.projectConfig, "relationshipToSubscriber", RELATIONSHIP_HEADER_ALIASES)),
      dateOfBirth: findValue(raw, projectAliases(options.projectConfig, "dateOfBirth", DATE_OF_BIRTH_HEADER_ALIASES)),
      dateOfService: (options.projectConfig?.id === "medrevenue" ? findValue(raw, ["DOS"]) : undefined)
        ?? findValue(raw, projectAliases(options.projectConfig, "dateOfService", DATE_OF_SERVICE_HEADER_ALIASES)),
      serviceType: findValue(raw, projectAliases(options.projectConfig, "serviceType", SERVICE_TYPE_HEADER_ALIASES)),
      raw,
    };

    const batch = groupedRows.get(payer.id) ?? {
      payerId: payer.id,
      payerName: payer.name,
      rows: [],
    };
    batch.rows.push(eligibilityRow);
    groupedRows.set(payer.id, batch);
  });

  return {
    payerHeader,
    batches: Array.from(groupedRows.values()),
    unsupportedRows,
    totalRows: rows.length,
  };
}

function resolvePatientName(row: Record<string, unknown>, projectConfig?: WaystarProjectConfig): {
  firstName?: string;
  lastName?: string;
} {
  const explicitFirstName = findValue(row, projectAliases(projectConfig, "patientFirstName", FIRST_NAME_HEADER_ALIASES));
  const explicitLastName = findValue(row, projectAliases(projectConfig, "patientLastName", LAST_NAME_HEADER_ALIASES));
  if (explicitFirstName || explicitLastName) {
    return {
      firstName: explicitFirstName,
      lastName: explicitLastName,
    };
  }

  const fullName = findValue(row, projectAliases(projectConfig, "patientName", FULL_NAME_HEADER_ALIASES));
  return splitPatientName(fullName);
}

export function splitPatientName(fullName?: string): {
  firstName?: string;
  lastName?: string;
} {
  const normalized = asText(fullName).replace(/\s+/g, " ").trim();
  if (!normalized) return {};

  if (normalized.includes(",")) {
    const [lastNamePart, firstNamePart] = normalized.split(",", 2).map((part) => part.trim());
    return {
      firstName: firstNamePart || undefined,
      lastName: lastNamePart || undefined,
    };
  }

  const parts = normalized.split(" ").filter(Boolean);
  if (parts.length === 1) {
    return { firstName: parts[0] };
  }

  return {
    firstName: parts.slice(0, -1).join(" ") || undefined,
    lastName: parts.at(-1) || undefined,
  };
}

function readWaystarPayerMappings(workbook: XLSX.WorkBook): WaystarPayerPortalMapping[] {
  const supportedSheetNames = [PAYER_MAPPINGS_SHEET, WAYSTAR_PAYER_MAPPINGS_SHEET, BCBS_PAYER_MAPPINGS_SHEET].map(normalizeHeader);
  const sheetName = workbook.SheetNames.find((name) =>
    supportedSheetNames.includes(normalizeHeader(name))
  );
  const sheet = sheetName ? workbook.Sheets[sheetName] : null;
  if (!sheet) return [];

  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: "",
    raw: false,
  });

  return rows
    .map((row) => ({
      inputInsurancePayerState: findValue(row, ["input insurance payer state"]) ?? "",
      payerPortal: findValue(row, ["payer portal"]) ?? "",
    }))
    .filter((mapping) => mapping.inputInsurancePayerState && mapping.payerPortal);
}

function resolveWaystarPayer(
  insuranceName: string,
  payerMappings: WaystarPayerPortalMapping[] = [],
): WaystarPayerHandler | null {
  const normalizedInsuranceName = normalizeHeader(insuranceName);
  if (normalizedInsuranceName === normalizeHeader("BCBS Federal Employee Plan PPO")) {
    return matchWaystarPayer(insuranceName);
  }
  if (normalizedInsuranceName === normalizeHeader("Aetna Health Plans")) {
    return matchWaystarPayer(insuranceName);
  }
  const matchingMappings = payerMappings.filter(
    (entry) => normalizeHeader(entry.inputInsurancePayerState) === normalizedInsuranceName,
  );
  const mapping = matchingMappings[0];
  if (normalizedInsuranceName === "united healthcare") {
    const portalMatch = mapping ? matchWaystarPayerByPortalName(mapping.payerPortal) : null;
    console.info(`[waystar-uhc-diag] resolveWaystarPayer ${JSON.stringify({
      insuranceName,
      normalizedInsuranceName,
      matchingMappingCount: matchingMappings.length,
      matchingMappings: matchingMappings.map((entry) => ({
        inputInsurancePayerState: entry.inputInsurancePayerState,
        payerPortal: entry.payerPortal,
      })),
      selectedMapping: mapping
        ? {
            inputInsurancePayerState: mapping.inputInsurancePayerState,
            payerPortal: mapping.payerPortal,
          }
        : null,
      portalMatchId: portalMatch?.id ?? null,
    })}`);
  }
  if (mapping) {
    // A configured mapping is authoritative. Never silently fall back to the
    // input payer, because that can select a different Waystar payer.
    return matchWaystarPayerByPortalName(mapping.payerPortal);
  }

  return matchWaystarPayer(insuranceName);
}

function findInsuranceHeader(headers: string[], projectAliases: readonly string[] = []): string | null {
  const aliases = new Set([...INSURANCE_HEADER_ALIASES, ...projectAliases].map(normalizeHeader));
  return headers.find((header) => aliases.has(normalizeHeader(header))) ??
    headers.find(isLikelyInsuranceHeader) ??
    null;
}

function findPreferredHeader(headers: string[], aliases: readonly string[]): string | undefined {
  for (const alias of aliases) {
    const header = headers.find((candidate) => normalizeHeader(candidate) === normalizeHeader(alias));
    if (header) return header;
  }
  return undefined;
}

function projectPayerMappings(projectConfig?: WaystarProjectConfig): WaystarPayerPortalMapping[] {
  return Object.entries(projectConfig?.payerNameMappings ?? {}).map(([inputInsurancePayerState, payerPortal]) => ({
    inputInsurancePayerState,
    payerPortal,
  }));
}

function projectAliases(
  projectConfig: WaystarProjectConfig | undefined,
  field: string,
  defaults: readonly string[],
): readonly string[] {
  return [...defaults, ...(projectConfig?.inputColumnMappings?.[field] ?? [])];
}

function isPayerEnabledForProject(payerId: string, projectConfig?: WaystarProjectConfig): boolean {
  if (!projectConfig?.payers) return true;
  return Object.prototype.hasOwnProperty.call(projectConfig.payers, payerId);
}

function matchProjectPayerRoutingRule(
  insuranceName: string,
  memberId: string | undefined,
  projectConfig?: WaystarProjectConfig,
): string | undefined {
  if (projectConfig?.id === "medrevenue") {
    const matchesName = (payerId: string) => projectConfig.payerRoutingRules?.some((rule) =>
      rule.payerId === payerId && matchesProjectPayerRoutingRule(
        { ...rule, memberIdPrefixAlternative: undefined, memberIdStartsWithAlphabetic: false },
        insuranceName, memberId,
      )
    );
    if (matchesName("blue-shield")) return "blue-shield";
    for (const payerId of ["aetna", "umr", "cigna-open-access-plus"]) {
      if (matchesName(payerId)) return payerId;
    }
    if ((memberId ?? "").trim().toUpperCase().startsWith("X")) {
      // Named Aetna/UMR/Cigna above and Blue Cross take priority over the X fallback.
      return matchesName("bcbs-ppo") ? "bcbs-ppo" : "blue-shield";
    }
    // Medicare member IDs can start with 9. Keep the named Medicare payer
    // before the numeric-prefix fallback can redirect the row to UHC.
    if (matchWaystarPayer(insuranceName)?.id === "medicare") return "medicare";
  }
  const preferredNameRule = projectConfig?.payerRoutingRules?.find((rule) =>
    rule.preferInsuranceName && matchesProjectPayerRoutingRule(
      { ...rule, memberIdPrefixAlternative: undefined }, insuranceName, memberId,
    )
  );
  if (preferredNameRule) return preferredNameRule.payerId;
  // Explicit member prefixes override conflicting insurance names.
  const prefixRule = projectConfig?.payerRoutingRules?.find((rule) =>
    rule.memberIdPrefixAlternative && (memberId ?? "").trim().toUpperCase().startsWith(rule.memberIdPrefixAlternative.toUpperCase())
  );
  if (prefixRule) return prefixRule.payerId;
  return projectConfig?.payerRoutingRules?.find((rule) =>
    matchesProjectPayerRoutingRule(rule, insuranceName, memberId)
  )?.payerId;
}

function isPayerAllowedByProjectRoutingRules(
  payerId: string,
  insuranceName: string,
  memberId: string | undefined,
  projectConfig?: WaystarProjectConfig,
): boolean {
  const payerRules = projectConfig?.payerRoutingRules?.filter((rule) => rule.payerId === payerId) ?? [];
  return payerRules.length === 0 || payerRules.some((rule) => matchesProjectPayerRoutingRule(rule, insuranceName, memberId));
}

function matchesProjectPayerRoutingRule(
  rule: NonNullable<WaystarProjectConfig["payerRoutingRules"]>[number],
  insuranceName: string,
  memberId: string | undefined,
): boolean {
  const normalizedInsurance = normalizeHeader(insuranceName);
  const compactInsurance = normalizeCompact(insuranceName);
  if (rule.memberIdPrefixAlternative && (memberId ?? "").trim().toUpperCase().startsWith(rule.memberIdPrefixAlternative.toUpperCase())) return true;
  const nameMatches = rule.insuranceNameAliases.some((alias) => {
    const normalizedAlias = normalizeHeader(alias);
    const compactAlias = normalizeCompact(alias);
    if (rule.insuranceNameMatch === "contains") {
      return ` ${normalizedInsurance} `.includes(` ${normalizedAlias} `) || compactInsurance.includes(compactAlias);
    }
    return normalizedInsurance === normalizedAlias
      || normalizedInsurance.startsWith(`${normalizedAlias} `)
      || compactInsurance === compactAlias
      || compactInsurance.startsWith(compactAlias);
  });
  if (!nameMatches) return false;
  return !rule.memberIdStartsWithAlphabetic || /^[A-Za-z]/.test(memberId ?? "");
}

function isLikelyInsuranceHeader(header: string): boolean {
  const normalized = normalizeHeader(header);
  const tokens = new Set(normalized.split(" ").filter(Boolean));
  const hasPayerOrInsurance = tokens.has("payer") || tokens.has("insurance");
  const hasNameOrState = tokens.has("name") || tokens.has("state") || tokens.has("plan");
  return hasPayerOrInsurance && hasNameOrState;
}

function findValue(row: Record<string, unknown>, aliases: readonly string[]): string | undefined {
  const normalizedAliases = new Set(aliases.map(normalizeHeader));
  const key = Object.keys(row).find((header) => normalizedAliases.has(normalizeHeader(header)));
  const value = key ? asText(row[key]) : "";
  return value || undefined;
}

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

function normalizeCompact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function asText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

