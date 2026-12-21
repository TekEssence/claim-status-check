import ExcelJS from "exceljs";
import type { EligibilityInputRow, EligibilityResult } from "../../types";
import type { EligibilityProjectId } from "../../projects";
import { medRevenueDisplayCoverageStatus } from "./medrevenue-status";

const LEGACY_OUTPUT_COLUMNS: Array<{
  header: string;
  value: (row: EligibilityInputRow | undefined, result: EligibilityResult | undefined, error: string | undefined) => unknown;
}> = [
  { header: "Bot Entered Relationship to Subscriber", value: (row, result) => result?.relationshipToSubscriber || row?.relationshipToSubscriber || "Self" },
  { header: "Bot Coverage Status", value: (_row, result) => result?.coverageStatus ?? "" },
  { header: "Bot Network", value: (_row, result) => result?.inOutNetwork ?? "" },
  { header: "Bot Plan Type", value: (_row, result) => result?.planType ?? "" },
  { header: "Bot Plan Name", value: (_row, result) => result?.planName ?? "" },
  { header: "Bot Effective Date", value: (_row, result) => result?.effectiveDate ?? "" },
  { header: "Bot Termination Date", value: (_row, result) => result?.terminationDate ?? "" },
  { header: "Bot Premium Paid End Date", value: (_row, result) => result?.premiumPaidEndDate ?? "" },
  { header: "Bot Insurance Type", value: (_row, result) => result?.insuranceType ?? "" },
  { header: "Bot Group Number", value: (_row, result) => result?.groupNumber ?? "" },
  { header: "Bot Plan Date", value: (_row, result) => result?.planDate ?? "" },
  { header: "Bot Primary Care Provider", value: (_row, result) => result?.primaryCareProvider ?? "" },
  { header: "Bot IPA", value: (_row, result) => result?.ipa ?? "" },
  { header: "Bot Coverage Description", value: (_row, result) => result?.coverageDescription ?? "" },
  { header: "Bot Coinsurance", value: (_row, result) => result?.coinsurance ?? "" },
  { header: "Bot Copay", value: (_row, result) => result?.copay ?? "" },
  { header: "Bot Deductible", value: (_row, result) => result?.deductible ?? "" },
  { header: "Bot Deductible Met", value: (_row, result) => result?.deductibleMet ?? "" },
  { header: "Bot Out of Pocket", value: (_row, result) => result?.outOfPocket ?? "" },
  { header: "Bot Out of Pocket Met", value: (_row, result) => result?.outOfPocketMet ?? "" },
  { header: "Bot Payer Note", value: (_row, result) => result?.specialistPayerNote ?? "" },
  {
    header: "Bot Benefits",
    value: (_row, result) => result?.benefits
      .map((benefit) => `${benefit.serviceType}: ${benefit.coverageStatus}${benefit.notes ? ` (${benefit.notes})` : ""}`)
      .join(" | ") ?? "",
  },
  { header: "Bot Error", value: (_row, _result, error) => error ?? "" },
];


const BCBS_OUTPUT_COLUMNS = [LEGACY_OUTPUT_COLUMNS[1], LEGACY_OUTPUT_COLUMNS[5], LEGACY_OUTPUT_COLUMNS[6], LEGACY_OUTPUT_COLUMNS[8], LEGACY_OUTPUT_COLUMNS[8], LEGACY_OUTPUT_COLUMNS[0], LEGACY_OUTPUT_COLUMNS[3], LEGACY_OUTPUT_COLUMNS[8]].map((column) => ({ ...column }));

BCBS_OUTPUT_COLUMNS[0].header = "Coverage Status";
BCBS_OUTPUT_COLUMNS[0].value = (_row, result, _error) => formatWaystarCoverageStatus(result);
BCBS_OUTPUT_COLUMNS[1] = { header: "Eff Date", value: (_row, result) => splitOutputDateRange(result?.effectiveDate).effectiveDate };
BCBS_OUTPUT_COLUMNS[2] = { header: "End Date", value: (_row, result) => result?.terminationDate || splitOutputDateRange(result?.effectiveDate).endDate || "" };
BCBS_OUTPUT_COLUMNS[3] = { header: "Other Ins", value: (_row, result) => result?.otherInsurance || "" };
BCBS_OUTPUT_COLUMNS[4] = { header: "Other Ins Eff Date", value: (_row, result) => result?.otherInsuranceEffectiveDate || "" };
BCBS_OUTPUT_COLUMNS[5].header = "Relationship to Subscriber";
BCBS_OUTPUT_COLUMNS[6].header = "Plan Type";
BCBS_OUTPUT_COLUMNS[7] = {
  header: "Bot Insurance Type",
  value: (_row, result) => formatWaystarInsuranceType(result?.insuranceType, result?.planType),
};
function splitOutputDateRange(value?: string): { effectiveDate: string; endDate: string } {
  const [effectiveDate = "", endDate = ""] = (value ?? "").split(/\s*\bto\b\s*/i, 2);
  return { effectiveDate: effectiveDate.trim(), endDate: endDate.trim() };
}
function formatOutputValue(value: unknown): unknown {
  if (value === null || value === undefined) return "-";
  if (typeof value === "string" && value.trim() === "") return "-";
  return value;
}

function normalizeHeader(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function stripExistingWaystarOutputColumns(sheet: ExcelJS.Worksheet, outputHeaders: string[]): void {
  const headerRow = sheet.getRow(1);
  const normalizedHeaders = outputHeaders.map(normalizeHeader);
  for (let column = sheet.columnCount; column >= 1; column -= 1) {
    const matches = normalizedHeaders.every((header, offset) =>
      normalizeHeader(headerRow.getCell(column + offset).value) === header
    );
    if (matches) {
      sheet.spliceColumns(column, outputHeaders.length);
    }
  }
}

export function formatWaystarInsuranceType(insuranceType?: string, planType?: string): string {
  const base = String(insuranceType ?? "").trim();
  const planKind = detectPlanKind(planType);
  if (!planKind) return base;
  if (new RegExp(`\\b${planKind}\\b`, "i").test(base)) return base;
  return base ? `${base} (${planKind})` : planKind;
}

export function extractWaystarPayerResponseReason(result: EligibilityResult | undefined): string {
  return medRevenuePayerResponseReason(result);
}

export function isWaystarSubscriberNotFound(result: EligibilityResult | undefined): boolean {
  if (!result) return false;
  const planStatus = String(result.planStatus ?? "").trim();
  const metadata = (result.metadata ?? {}) as Record<string, unknown>;
  const payerReason = extractWaystarPayerResponseReason(result);
  const candidates = [
    planStatus,
    payerReason,
    String(metadata.overallStatus ?? ""),
    String(metadata.planStatus ?? ""),
    String(metadata.status ?? ""),
  ];
  return candidates.some((value) => /\b(?:subscriber(?:\s*\/\s*insured)?|member)\s+not\s+found\b/i.test(value));
}

export function formatWaystarCoverageStatus(
  result: EligibilityResult | undefined,
): string {
  if (result?.coverageStatus === "active" || result?.coverageStatus === "inactive") {
    return result.coverageStatus;
  }
  if (isWaystarSubscriberNotFound(result)) {
    const reason = extractWaystarPayerResponseReason(result).replace(/^reason\s*:\s*/i, "").trim();
    return reason || "Subscriber Not Found";
  }
  const planStatus = String(result?.planStatus ?? "").trim();
  if (planStatus) {
    return planStatus;
  }
  const coverageStatus = String(result?.coverageStatus ?? "").trim();
  if (coverageStatus && coverageStatus !== "unknown" && coverageStatus !== "error") {
    return coverageStatus;
  }
  return "error";
}

export function sanitizeWaystarErrorMessage(message?: string): string {
  const raw = String(message ?? "").trim();
  if (!raw) return "";
  const withoutAnsi = raw.replace(/\u001b\[[0-9;]*m|\[[0-9]+m/g, "");
  const firstLine = withoutAnsi.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? withoutAnsi;
  const normalized = withoutAnsi.toLowerCase();
  if (
    normalized.includes("presssequentially") ||
    normalized.includes("waiting for locator") ||
    normalized.includes("locator(") ||
    normalized.includes("call log:")
  ) {
    if (normalized.includes("#fname") || normalized.includes("first name")) {
      return "Waystar First Name field did not become ready before timeout. The row was not submitted.";
    }
    if (normalized.includes("#lname") || normalized.includes("last name")) {
      return "Waystar Last Name field did not become ready before timeout. The row was not submitted.";
    }
    if (normalized.includes("#sbrid") || normalized.includes("member id") || normalized.includes("subscriber id")) {
      return "Waystar Member ID field did not become ready before timeout. The row was not submitted.";
    }
    if (normalized.includes("#dob") || normalized.includes("date of birth")) {
      return "Waystar Date of Birth field did not become ready before timeout. The row was not submitted.";
    }
    if (normalized.includes("#ddlstccode") || normalized.includes("service type")) {
      return "Waystar Service Type field did not become ready before timeout. The row was not submitted.";
    }
    if (normalized.includes("#submitinquiry") || normalized.includes("submit inquiry")) {
      return "Waystar Submit Inquiry button did not become ready before timeout. The row was not submitted.";
    }
    return "Waystar portal field did not become ready before timeout. The row was not submitted.";
  }
  if (/\btimeout\b/i.test(firstLine) || /\btimed out\b/i.test(firstLine)) {
    return "Waystar portal timed out before this row could be completed.";
  }
  return firstLine;
}

function medRevenuePayerResponseReason(result: EligibilityResult | undefined): string {
  const payerResponse = result?.metadata?.payerResponse;
  if (!payerResponse || typeof payerResponse !== "object") return "";
  const reason = (payerResponse as Record<string, unknown>).reason;
  return sanitizeWaystarErrorMessage(typeof reason === "string" ? reason : String(reason ?? ""));
}

function getPrimaryInsuranceName(row: EligibilityInputRow | undefined): string {
  if (!row?.raw) return "";
  const raw = row.raw;
  const headerKeys = Object.keys(raw);
  const insuranceAliases = [
    "primary insurance name",
    "primary insurance",
    "payer",
    "payer name",
    "insurance name",
    "insurance",
  ];
  for (const alias of insuranceAliases) {
    const key = headerKeys.find((k) => k.toLowerCase().includes(alias));
    if (key) return String(raw[key]).trim();
  }
  // Fallback: look for any key containing "payer" or "insurance"
  const fallbackKey = headerKeys.find(
    (k) => k.toLowerCase().includes("payer") || k.toLowerCase().includes("insurance")
  );
  if (fallbackKey) return String(raw[fallbackKey]).trim();
  return "";
}

function medRevenueErrorMessage(result: EligibilityResult | undefined, error?: string): string {
  const sanitizedError = sanitizeWaystarErrorMessage(error);
  const payerReason = medRevenuePayerResponseReason(result);
  const hasResolvedCoverage = result?.coverageStatus === "active" || result?.coverageStatus === "inactive";
  if (sanitizedError) {
    if (payerReason && /subscriber not found|failed at payer|payer response did not establish/i.test(sanitizedError)) {
      return payerReason;
    }
    return sanitizedError;
  }
  if (hasResolvedCoverage) {
    return "";
  }
  if (payerReason) {
    return payerReason;
  }
  return sanitizeWaystarErrorMessage(result?.planStatus) || "";
}
function detectPlanKind(planType?: string): "PPO" | "HMO" | undefined {
  const compact = String(planType ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, "");
  if (!compact) return undefined;
  if (compact.includes("PPO")) return "PPO";
  if (compact.includes("HMO")) return "HMO";
  return undefined;
}

function copyWorksheetValues(source: ExcelJS.Worksheet, target: ExcelJS.Worksheet) {
  source.eachRow({ includeEmpty: true }, (sourceRow, rowNumber) => {
    const targetRow = target.getRow(rowNumber);
    sourceRow.eachCell({ includeEmpty: true }, (sourceCell, columnNumber) => {
      const targetCell = targetRow.getCell(columnNumber);
      targetCell.value = sourceCell.value;
      targetCell.style = structuredClone(sourceCell.style);
      targetCell.numFmt = sourceCell.numFmt;
    });
    targetRow.height = sourceRow.height;
  });
  for (let column = 1; column <= source.columnCount; column += 1) {
    target.getColumn(column).width = source.getColumn(column).width;
  }
}

function styleLogSheet(sheet: ExcelJS.Worksheet) {
  const header = sheet.getRow(1);
  header.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF5B9BD5" } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  });
  header.height = 26;
  sheet.columns.forEach((column) => {
    column.width = 24;
  });
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber > 1) {
      row.eachCell((cell) => {
        cell.alignment = { vertical: "top", wrapText: true };
      });
    }
  });
}

export function getMedRevenueOutputWorksheet(workbook: ExcelJS.Workbook): ExcelJS.Worksheet {
  const sheet = workbook.getWorksheet("Output") ?? workbook.worksheets[0];
  if (!sheet) throw new Error("The eligibility output workbook does not contain a worksheet.");
  return sheet;
}

export async function buildWaystarOutputWorkbook(options: {
  inputFile: File;
  rows: Map<number, EligibilityInputRow>;
  results: Map<number, EligibilityResult>;
  errors: Map<number, string>;
  projectId?: EligibilityProjectId;
}): Promise<Buffer> {
  if (options.projectId === "medrevenue") {
    return buildMedRevenueWaystarOutputWorkbook(options);
  }
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await options.inputFile.arrayBuffer());
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error("The eligibility workbook does not contain a worksheet.");

  const outputColumns = [
    ...BCBS_OUTPUT_COLUMNS,
    { header: "Comments", value: (_row: EligibilityInputRow | undefined, result: EligibilityResult | undefined) => {
      const insuranceName = getPrimaryInsuranceName(_row);
      const coverageStatus = result?.coverageStatus || "";
      const effDate = result?.effectiveDate || "";
      const planType = result?.planType || "";
      const relationship = result?.relationshipToSubscriber || "";
      const insuranceType = result?.insuranceType || "";
      return `The patient's insurance coverage with ${insuranceName} is ${coverageStatus}, effective from ${effDate}, under the ${planType} plan, with the subscriber relationship as ${relationship} and insurance type as ${insuranceType}.`;
    }},
    {
      header: "error",
      value: (_row: EligibilityInputRow | undefined, result: EligibilityResult | undefined, error: string | undefined) =>
        sanitizeWaystarErrorMessage(error || (!result
          ? "Eligibility row was not processed before output was created."
          : result.coverageStatus === "error" || result.coverageStatus === "unknown"
          ? result.planStatus || "The payer response did not establish eligibility."
          : "")),
    },
  ];
  stripExistingWaystarOutputColumns(sheet, outputColumns.map((column) => column.header));
  const outputStartColumn = sheet.columnCount + 1;
  const headerRow = sheet.getRow(1);
  outputColumns.forEach((column, offset) => {
    const cell = headerRow.getCell(outputStartColumn + offset);
    cell.value = column.header;
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E78" } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = {
      top: { style: "thin", color: { argb: "FFB4C6E7" } },
      left: { style: "thin", color: { argb: "FFB4C6E7" } },
      bottom: { style: "thin", color: { argb: "FFB4C6E7" } },
      right: { style: "thin", color: { argb: "FFB4C6E7" } },
    };
    sheet.getColumn(outputStartColumn + offset).width = Math.max(14, Math.min(32, column.header.length + 2));
  });
  headerRow.height = Math.max(headerRow.height || 15, 30);

  const rowIndexes = new Set([
    ...options.rows.keys(),
    ...options.results.keys(),
    ...options.errors.keys(),
  ]);
  for (const rowIndex of rowIndexes) {
    const row = options.rows.get(rowIndex);
    const result = options.results.get(rowIndex);
    const error = options.errors.get(rowIndex);
    const worksheetRow = sheet.getRow(rowIndex);
    let maxLines = 1;
    outputColumns.forEach((column, offset) => {
      const cell = worksheetRow.getCell(outputStartColumn + offset);
      const formatted = formatOutputValue(column.value(row, result, error));
      if (typeof formatted === "string" && formatted.includes("\n")) {
        maxLines = Math.max(maxLines, formatted.split(/\r?\n/).length);
      }
      cell.value = formatted as ExcelJS.CellValue;
      cell.alignment = { vertical: "top", wrapText: true };
      {
        cell.border = {
          top: { style: "thin", color: { argb: "FFD9E2F3" } },
          left: { style: "thin", color: { argb: "FFD9E2F3" } },
          bottom: { style: "thin", color: { argb: "FFD9E2F3" } },
          right: { style: "thin", color: { argb: "FFD9E2F3" } },
        };
      }
    });
    if (maxLines > 1) {
      worksheetRow.height = Math.max(worksheetRow.height || 15, maxLines * 16);
    }
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function buildMedRevenueWaystarOutputWorkbook(options: {
  inputFile: File;
  rows: Map<number, EligibilityInputRow>;
  results: Map<number, EligibilityResult>;
  errors: Map<number, string>;
}): Promise<Buffer> {
  const sourceWorkbook = new ExcelJS.Workbook();
  await sourceWorkbook.xlsx.load(await options.inputFile.arrayBuffer());
  const sourceSheet = sourceWorkbook.worksheets[0];
  if (!sourceSheet) throw new Error("The eligibility workbook does not contain a worksheet.");

  const workbook = new ExcelJS.Workbook();
  const inputSheet = workbook.addWorksheet("Input");
  copyWorksheetValues(sourceSheet, inputSheet);
  const sheet = workbook.addWorksheet("Output");
  copyWorksheetValues(sourceSheet, sheet);
  const auditSheet = workbook.addWorksheet("Audit Log");
  auditSheet.addRow(["Timestamp", "Row", "Status", "Message"]);
  const errorSheet = workbook.addWorksheet("Error Log");
  errorSheet.addRow(["Timestamp", "Row", "Error"]);

  // Extend the established columns only for MedRevenue.
  const outputColumns = [
    ...BCBS_OUTPUT_COLUMNS.map((column) => ({ ...column })),
    { header: "Address", value: (_row: EligibilityInputRow | undefined, result: EligibilityResult | undefined) => medRevenueSubscriberAddress(result) },
    { header: "Plan Date", value: (_row: EligibilityInputRow | undefined, result: EligibilityResult | undefined) => result?.planDate ?? "" },
    {
      header: "Service Type",
      value: (_row: EligibilityInputRow | undefined, result: EligibilityResult | undefined) =>
        String(result?.metadata?.medRevenueOutputServiceType ?? result?.metadata?.medRevenuePrescriptionDrugServiceType ?? ""),
    },
    { header: "IPA", value: (_row: EligibilityInputRow | undefined, result: EligibilityResult | undefined) => result?.ipa ?? "" },
  ];
  if (Array.from(options.results.values()).some((result) => result.payerId === "bcbs-ppo" || result.payerId === "blue-shield")) {
    outputColumns.push(
      { header: "Secondary Coverage Description", value: (_row, result) => String(result?.metadata?.medRevenueSecondaryCoverageDescription ?? "") },
      { header: "Secondary COB Date", value: (_row, result) => String(result?.metadata?.medRevenueSecondaryCobDate ?? "") },
      { header: "Secondary Group or Policy Number", value: (_row, result) => String(result?.metadata?.medRevenueSecondaryGroupOrPolicyNumber ?? "") },
    );
  }
  if (Array.from(options.results.values()).some((result) => result.payerId === "medicare")) {
    outputColumns.push({
      header: "Date of Death",
      value: (_row, result) => result?.payerId === "medicare"
        ? String(result?.metadata?.medRevenueMedicareDateOfDeathStatus ?? "-")
        : "",
    });
  }
  stripExistingWaystarOutputColumns(sheet, outputColumns.map((column) => column.header));
  outputColumns[1] = { header: "Eff Date", value: (_row, result) => result?.effectiveDate ?? "" };
  outputColumns[2] = { header: "End Date", value: (_row, result) => result?.terminationDate ?? "" };
  outputColumns[0] = {
    header: "Coverage Status",
    value: (_row, result) => medRevenueDisplayCoverageStatus(result),
  };
  const outputStartColumn = sheet.columnCount + 1;
  const headerRow = sheet.getRow(1);
  outputColumns.forEach((column, offset) => {
    const cell = headerRow.getCell(outputStartColumn + offset);
    cell.value = column.header;
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E78" } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = {
      top: { style: "thin", color: { argb: "FFB4C6E7" } },
      left: { style: "thin", color: { argb: "FFB4C6E7" } },
      bottom: { style: "thin", color: { argb: "FFB4C6E7" } },
      right: { style: "thin", color: { argb: "FFB4C6E7" } },
    };
    sheet.getColumn(outputStartColumn + offset).width = Math.max(14, Math.min(32, column.header.length + 2));
  });
  headerRow.height = Math.max(headerRow.height || 15, 30);

  const rowIndexes = new Set([
    ...options.rows.keys(),
    ...options.results.keys(),
    ...options.errors.keys(),
  ]);
  for (const rowIndex of rowIndexes) {
    const row = options.rows.get(rowIndex);
    const result = options.results.get(rowIndex);
    const error = medRevenueErrorMessage(result, options.errors.get(rowIndex) || (!result ? "Eligibility row was not processed before output was created." : undefined));
    const rowFailed = Boolean(error) || result?.coverageStatus?.trim().toLowerCase() === "error";
    const worksheetRow = sheet.getRow(rowIndex);
    outputColumns.forEach((column, offset) => {
      const cell = worksheetRow.getCell(outputStartColumn + offset);
      const value = rowFailed
        ? column.header === "Coverage Status" ? medRevenueDisplayCoverageStatus(result) || "error" : "-"
        : column.value(row, result, error);
      cell.value = formatOutputValue(value) as ExcelJS.CellValue;
      cell.alignment = { vertical: "top", wrapText: true };
      cell.border = {
        top: { style: "thin", color: { argb: "FFD9E2F3" } },
        left: { style: "thin", color: { argb: "FFD9E2F3" } },
        bottom: { style: "thin", color: { argb: "FFD9E2F3" } },
        right: { style: "thin", color: { argb: "FFD9E2F3" } },
      };
    });
    const processedAt = new Date().toISOString();
    const status = rowFailed ? "Failed" : "Completed";
    const message = error || medRevenueErrorMessage(result) || result?.coverageStatus || "Eligibility verification completed.";
    auditSheet.addRow([processedAt, rowIndex, status, message]);
    if (rowFailed) errorSheet.addRow([processedAt, rowIndex, error || medRevenueErrorMessage(result) || "The payer response did not establish eligibility."]);
  }
  styleLogSheet(auditSheet);
  styleLogSheet(errorSheet);

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function medRevenueSubscriberAddress(result: EligibilityResult | undefined): string {
  if (!result) return "";
  const fullPayerResponse = result.metadata?.fullPayerResponse;
  const fullSubscriberInformation = fullPayerResponse && typeof fullPayerResponse === "object"
    ? (fullPayerResponse as Record<string, unknown>).subscriberInformation
    : undefined;
  return findAddress(fullSubscriberInformation) ||
    findAddress(result.metadata?.subscriberInformation) ||
    result.address ||
    "";
}

function findAddress(value: unknown): string {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const address = findAddress(entry);
      if (address) return address;
    }
    return "";
  }
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  const address = String(record.address ?? "").trim();
  if (address) return address;
  for (const nested of Object.values(record)) {
    const nestedAddress = findAddress(nested);
    if (nestedAddress) return nestedAddress;
  }
  return "";
}
