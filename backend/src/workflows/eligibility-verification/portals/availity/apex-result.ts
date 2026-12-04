export const emptyApexResult = {
  "Coverage Status": "",
  "Eff Date": "",
  "Termed date": "",
  "Relationship to Subscriber": "",
  "Plan Type": "",
  "In Network / Out of Network": "",
};

export function apexNetworkStatus(label: string): string {
  const normalized = label.toLowerCase().replace(/[-\s]+/g, "");
  if (normalized === "innetwork") return "In Network";
  if (normalized === "outofnetwork") return "Out of Network";
  return "";
}

export function readApexTermedDate(text: string): string {
  const date = "([A-Za-z]{3,9}\\s+\\d{1,2},\\s*\\d{4}|\\d{1,2}/\\d{1,2}/\\d{4})";
  return text.match(new RegExp(`(?:^|\\n)[ \\t]*(?:Plan End Date|Termination Date|Termed Date)[ \\t]*:?\\s*${date}`, "i"))?.[1] ?? "";
}

export function readApexDates(text: string): { effectiveDate: string; endDate: string } {
  const date = "([A-Za-z]{3,9}\\s+\\d{1,2},\\s*\\d{4}|\\d{1,2}/\\d{1,2}/\\d{4})";
  const plan = text.match(new RegExp(`\\bPlan\\s+Date\\s*:?\\s*${date}\\s*[-–—]\\s*${date}`, "i"));
  const eligibilityBegin = text.match(new RegExp(`\\bEligibility\\s+Begin\\s+Date\\s*:?\\s*${date}`, "i"));
  const eligibilityEnd = text.match(new RegExp(`\\bEligibility\\s+End\\s+Date\\s*:?\\s*${date}`, "i"));
  return {
    effectiveDate: eligibilityBegin?.[1] || plan?.[1] || "",
    endDate: eligibilityEnd?.[1] || plan?.[2] || readApexTermedDate(text),
  };
}
