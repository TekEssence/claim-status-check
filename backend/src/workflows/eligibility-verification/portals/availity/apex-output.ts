import ExcelJS from "exceljs";

export const APEX_OUTPUT_HEADERS = [
  "Coverage Status", "Eff Date", "Termed date", "Relationship to Subscriber",
  "Plan Type", "In Network / Out of Network", "Notes", "Error",
] as const;

function value(row: Record<string, unknown>, key: string): string {
  return String(row[key] ?? "").trim();
}

export function apexPayerDisplayName(inputPayer: string): string {
  const payer = inputPayer.trim();
  if (/^(?:ANTHEM\s*-\s*CA|Blue\s+Cross\s+Anthem)$/i.test(payer)) return "Blue Cross Anthem";
  if (/^Health\s*Net$/i.test(payer)) return "Health Net";
  return payer;
}

export function buildApexNotes(row: Record<string, unknown>, payerName: string): string {
  if (value(row, "Error") || !value(row, "Coverage Status") || !payerName.trim()) return "";
  const field = (key: string) => value(row, key) || "not available";
  return `The patient's insurance coverage with ${apexPayerDisplayName(payerName)} is ${field("Coverage Status")}, effective from ${field("Eff Date")}, with a termination date of ${field("Termed date")}. The relationship to the subscriber is ${field("Relationship to Subscriber")}, under the ${field("Plan Type")} plan. The network status is ${field("In Network / Out of Network")}.`;
}

export async function styleApexOutputHeaders(output: Buffer): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(output).buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) return output;
  const outputHeaders = new Set<string>(APEX_OUTPUT_HEADERS);
  sheet.getRow(1).eachCell((cell, column) => {
    const header = String(cell.value ?? "").trim();
    if (!outputHeaders.has(header)) return;
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1565C0" } };
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.alignment = { vertical: "middle", wrapText: true };
    if (header === "Notes") sheet.getColumn(column).width = 95;
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
