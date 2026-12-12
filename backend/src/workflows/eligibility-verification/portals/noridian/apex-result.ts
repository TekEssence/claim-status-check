export const APEX_NORIDIAN_BENEFIT_TABS = {
  "HMO/MA": "#hmo",
  MSP: "#msp",
  "Hospital/SNF": "#snf-inpatient",
} as const;

type BenefitTab = keyof typeof APEX_NORIDIAN_BENEFIT_TABS;
type BenefitDetails = Record<BenefitTab, string>;

export const APEX_NORIDIAN_OUTPUT_HEADERS = [
  "Coverage Status", "Eff Date", "Termed date", "Transaction ID",
  "HMO/MA", "HMO/MA Effective Date", "HMO/MA Termination Date", "MSP", "Hospital/SNF", "Notes",
] as const;

export type ApexNoridianResult = Record<(typeof APEX_NORIDIAN_OUTPUT_HEADERS)[number], string>;
export type ApexNoridianStay = { admitDate: string; endDate: string };
export type ApexNoridianPrimaryPlan = {
  payer?: string;
  effectiveDate?: string;
  status?: string;
  planType?: string;
  network?: string;
};

const DATE = String.raw`(\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2})\b`;
const LABELS = /(?:Coverage Status|Eligibility Status|Effective Date|Termination Date|Relationship to Subscriber|Insurer Name|Policy Number|MSP Diagnosis Code|Plan Code Number|(?:MA |MCO )?Plan Type|(?:Provider )?Network Status|Transaction ID)[ \t]*:/i;

function field(text: string, label: RegExp): string {
  const match = label.exec(text);
  if (!match) return "";
  const nextLine = text.slice(match.index + match[0].length).trimStart().split(/\r?\n/, 1)[0] ?? "";
  const value = nextLine.split(LABELS, 1)[0].trim();
  return /^(?:-|n\/a|not available|none)$/i.test(value) ? "" : value;
}

function partBStatus(partB: string, effective: string, termed: string, today: Date): string {
  const reported = field(partB, /(?:Coverage Status|Eligibility Status)[ \t]*:/i);
  if (reported) return reported;
  if (!effective) return "";
  // A reported ineligible period needs its own dates and reason to resolve coverage.
  if (/\bIneligible Period\b/i.test(partB)) return "";
  return coverageStatusForDates(effective, termed, today);
}

function coverageStatusForDates(effective: string, termed: string, today: Date): string {
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const start = localDateValue(effective);
  const end = termed ? localDateValue(termed) : Infinity;
  if (Number.isNaN(start) || Number.isNaN(end)) return "";
  return start <= date && date <= end ? "Active" : "Inactive";
}

function localDateValue(date: string): number {
  return Date.parse(date.replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$2/$3/$1"));
}

function hospitalSnfNote(stays: ApexNoridianStay[], today: Date): string {
  if (!stays.length) return "";
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const periods = stays.map(({ admitDate, endDate }) => ({
    start: localDateValue(admitDate),
    end: localDateValue(endDate),
  }));
  if (periods.some(({ start, end }) => start <= date && date <= end)) return "active SNF";
  if (periods.every(({ end }) => end < date)) return "inactive SNF";
  return "SNF found";
}

function labeledDate(text: string, label: "Effective Date" | "Termination Date"): string {
  const pattern = new RegExp(label + String.raw`[ \t]*:?\s*` + DATE, "i");
  return text.match(pattern)?.[1] ?? "";
}

function readHmoPeriods(text: string) {
  return text.split(/(?=\bInsurer Name[ \t]*:)/i).flatMap((record) => {
    const start = labeledDate(record, "Effective Date");
    const end = labeledDate(record, "Termination Date");
    const plan = field(record, /\b(?:Insurer Name|Plan Code Number|(?:MA |MCO )?Plan Type)[ \t]*:/i);
    return start || end || plan ? [{ start, end }] : [];
  });
}

function firstPartBBenefitPeriodDates(eligibility: string): Pick<ApexNoridianResult, "Eff Date" | "Termed date"> {
  const deductible = eligibility.match(/\bPart\s+B\s*[-–—:]?\s*Deductible\s+(?:and|&)\s+QMB\s+Information\b([\s\S]*?)(?=\n[ \t]*(?:Part\s+[A-D]\b|HMO\/MA\b|MSP\b|HHEH\b|Hospice\b|Hospital\/SNF\b)|$)/i)?.[1] ?? "";
  const firstPeriod = deductible.split(/\bBenefit\s+Period\s*:?\s*/i, 2)[1] ?? "";
  const range = firstPeriod.match(new RegExp("^" + DATE + String.raw`\s*(?:[-–—]|\bto\b)\s*` + DATE, "i"));
  return { "Eff Date": range?.[1] ?? "", "Termed date": range?.[2] ?? "" };
}

export function readApexNoridianTransactionId(resultText: string, subscriberNumber: string): string {
  const text = resultText.replace(/\u00a0/g, " ");
  const heading = /\bEligibility Benefits Response\b/i.exec(text);
  const header = text.slice(heading ? heading.index + heading[0].length : 0)
    .split(/\bPart\s+[AB]\s*[-–—:]?\s*(?:Beneficiary\s+(?:Details|Information)|Deductible\b)/i, 1)[0];
  const beneficiaries = [...header.matchAll(/\b(?:Medicare\s+(?:Number|ID)|MBI)(?:\s*:|\s+(?=[A-Z0-9]))\s*([A-Z0-9-]+)\b/gi)];
  if (beneficiaries.length !== 1) return "";
  const [beneficiary] = beneficiaries;
  const normalizeNumber = (value: string) => value.replace(/[\s-]+/g, "").toUpperCase();
  if (normalizeNumber(beneficiary[1]) !== normalizeNumber(subscriberNumber)) return "";

  const labels = [...header.matchAll(/\bTransaction\s+ID\b/gi)];
  if (labels.length !== 1) return "";
  return header.slice(labels[0].index)
    .match(/^Transaction\s+ID(?:\s*:|\s+)\s*([A-Z0-9._/-]*\d[A-Z0-9._/-]*)(?=\s|$)/i)?.[1] ?? "";
}

export function reportsNoBenefits(text: string): boolean {
  return /\bno (?:(?:HMO(?:\/MA)?|Medicare Advantage|MSP|Hospital(?:\/SNF)?|SNF|matching) )?(?:benefits?|records?|information|data|results?)(?: (?:is|are|were))? (?:available|found|to display)\b/i.test(text.replace(/\s+/g, " "))
    || /^(?:no (?:data|records|benefits|results)|no (?:HMO(?:\/MA)?|MSP|Hospital(?:\/SNF)?|SNF) (?:benefits|records))[.!]?\s*$/im.test(text);
}

const BENEFIT_SECTION_HEADINGS: Record<BenefitTab, RegExp> = {
  "HMO/MA": /^(?:Health Maintenance Organization\b.*\bHMO\/MA\b|HMO\/MA\b.*Benefit Information)/i,
  MSP: /^(?:Medicare Secondary Payer\b.*Benefit Information|MSP\b.*Benefit Information)/i,
  "Hospital/SNF": /^(?:Hospital\s*\/\s*SNF\s*[-–—:]?\s*Inpatient\b|Inpatient SNF Hospital Summary\b)/i,
};

export function readNoridianBenefitSections(text: string): Partial<BenefitDetails> {
  const sections: Partial<BenefitDetails> = {};
  let tab: BenefitTab | undefined;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const heading = (Object.keys(BENEFIT_SECTION_HEADINGS) as BenefitTab[])
      .find((name) => BENEFIT_SECTION_HEADINGS[name].test(line));
    if (heading) {
      tab = heading;
      sections[tab] = line;
    } else if (/^(?:Part\s+[A-D]\b|Home Health\b|HHEH\b|Hospice\b|DSMT\b|MNT\b|ESRD\b|End[- ]Stage Renal Disease\b|Preventive\b|MDPP\b|Medicare Diabetes Prevention Program\b|New Inquiry\b|Print Page\b|Return to Top\b|Date of Service\b)/i.test(line)) {
      tab = undefined;
    } else if (tab) {
      sections[tab] += "\n" + line;
    }
  }
  return sections;
}

function planDescription(effectiveDate: string, status: string): string {
  const normalized = status.toLowerCase();
  if (!effectiveDate) {
    return ["active", "inactive"].includes(normalized) ? `member's plan is ${normalized}` : "";
  }
  const plan = `member's plan is eff from ${effectiveDate}`;
  return plan + (normalized === "active" ? " still active" : normalized === "inactive" ? " and is inactive" : "");
}

function buildMedicareSecondaryNote(
  result: Omit<ApexNoridianResult, "Notes">,
  hmoFound: boolean,
  noHmo: boolean,
  today: Date,
  stayNote: string,
  network: string,
): string {
  const records = result.MSP.split(/(?=\bInsurer Name[ \t]*:)/i).flatMap((record) => {
    const insurer = field(record, /\bInsurer Name[ \t]*:/i);
    if (!insurer) return [];
    const start = labeledDate(record, "Effective Date");
    const end = labeledDate(record, "Termination Date");
    return [{
      insurer,
      start,
      end,
      status: coverageStatusForDates(start, end, today),
      diagnosis: field(record, /\bMSP Diagnosis Code[ \t]*:/i),
    }];
  });
  const active = records.filter((record) => record.status === "Active");
  const reportedOrder = result.MSP.match(/^[ \t]*(?:(?:Medicare )?Payer (?:Status|Order)[ \t]*:[ \t]*)?Medicare is (primary|secondary)\b/im)?.[1]?.toLowerCase();
  if (reportedOrder === "primary" || (reportedOrder !== "secondary" && !active.length)) return "";

  const applicable = active.some((record) => record.diagnosis) ? " for applicable services" : "";
  const mspDetails = records.map(({ insurer, start, end, status }) => [
    `As per portal MSP found as ${insurer}`,
    start && `eff from ${start}${status === "Active" ? " still active" : ""}`,
    end && `term date ${end}`,
  ].filter(Boolean).join(", "));
  return [
    `Medicare is secondary${applicable}`,
    planDescription(result["Eff Date"], result["Coverage Status"]),
    hmoFound ? "HMO found" : noHmo ? "no HMO" : "",
    ...mspDetails,
    network || "network status unavailable",
    stayNote,
    `Tx ID: ${result["Transaction ID"] || "unavailable"}.@ AS`,
  ].filter(Boolean).join(", ");
}

function buildPrimaryPlanNote(primaryPlan: ApexNoridianPrimaryPlan): string {
  const { payer, planType, effectiveDate = "", status = "", network = "" } = primaryPlan;
  if (!payer || /^medicare\b/i.test(payer)) return "";

  const plan = planDescription(effectiveDate, status);
  const primaryNetwork = network.replace(/^(in|out of) network$/i,
    (_, prefix: string) => prefix.toLowerCase() === "in" ? "In-Network" : "Out-of-Network");
  return [
    `${payer} is primary`,
    planType ? `${plan || "member's plan"} with ${planType}` : plan,
    primaryNetwork,
  ].filter(Boolean).join(", ") + ".";
}

function buildApexNoridianNotes(
  result: Omit<ApexNoridianResult, "Notes">,
  hmoPeriods: ReturnType<typeof readHmoPeriods>,
  today: Date,
  primaryPlan: ApexNoridianPrimaryPlan,
  stayNote: string,
  network: string,
): string {
  const hmoFound = hmoPeriods.length > 0;
  const noHmo = !hmoFound && reportsNoBenefits(result["HMO/MA"]);
  const payerNote = buildMedicareSecondaryNote(result, hmoFound, noHmo, today, stayNote, network) || buildPrimaryPlanNote(primaryPlan);
  if (payerNote) return payerNote;
  const noMsp = reportsNoBenefits(result.MSP);
  const noHospital = reportsNoBenefits(result["Hospital/SNF"]);
  if (!hmoFound && !noHmo && !noMsp && !noHospital && !stayNote) {
    const unreadable = (Object.keys(APEX_NORIDIAN_BENEFIT_TABS) as BenefitTab[]).filter((tab) => !result[tab]);
    if (unreadable.length) {
      return [planDescription(result["Eff Date"], result["Coverage Status"]),
        `Noridian benefit information unavailable for ${unreadable.join(", ")}`,
        result["Transaction ID"] && `Transaction ID: ${result["Transaction ID"]}`,
      ].filter(Boolean).join(". ").replace(/^./, (first) => first.toUpperCase()) + ".";
    }
    return "";
  }

  const status = result["Coverage Status"].toLowerCase();
  const currentDate = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const historicalHmo = hmoFound && hmoPeriods.every(({ end }) => localDateValue(end) < currentDate);
  const medicarePrimary = status === "active" && noMsp && (noHmo || historicalHmo);
  const parts: string[] = [];
  if (medicarePrimary) parts.push("Medicare is primary");
  const plan = planDescription(result["Eff Date"], status);
  if (plan) parts.push(plan);

  const transactionId = result["Transaction ID"] || "unavailable";
  if (hmoFound || stayNote) {
    parts.push(hmoFound ? "HMO found" : noHmo ? "no HMO" : "", network || "network status unavailable", stayNote, `Tx ID: ${transactionId}.`);
    const note = parts.filter(Boolean).join(", ");
    return note[0].toUpperCase() + note.slice(1);
  }

  const missingBenefits: string[] = [];
  if (noHmo) missingBenefits.push("HMO");
  if (noMsp && !medicarePrimary) missingBenefits.push("MSP");
  if (noHospital && !noHmo) missingBenefits.push("Hospital/SNF");
  if (missingBenefits.length) {
    const missing = `no benefits for ${missingBenefits.join(" and ")}`;
    parts.push(parts.length ? `and ${missing}` : missing);
  }

  const networkNote = network ? `it is ${network}` : "network status unavailable";
  const summary = parts.length ? `${parts.join(", ")} and ${networkNote}` : networkNote;
  return `${summary[0].toUpperCase()}${summary.slice(1)}, Transaction ID: ${transactionId}.`;
}

export function readApexNoridianPartB(eligibility: string, today: Date) {
  const partB = eligibility.match(/\bPart\s+B\s*[-–—:]?\s*Beneficiary\s+(?:Details|Information)\b([\s\S]*?)(?=\n\s*(?:Part\s+[ACD]\b|Part\s+B\s*[-–—:]?\s*(?:Coinsurance|Deductible)|HMO\/MA\b|MSP\b|Hospice\b)|$)/i)?.[1] ?? "";
  const multiplePeriods = [...partB.matchAll(/\bEffective Date\b/gi)].length > 1;
  const entitlementStart = multiplePeriods ? "" : labeledDate(partB, "Effective Date");
  const entitlementEnd = multiplePeriods ? "" : labeledDate(partB, "Termination Date");
  return {
    "Coverage Status": partBStatus(partB, entitlementStart, entitlementEnd, today),
    ...firstPartBBenefitPeriodDates(eligibility),
    network: field(partB, /(?:Provider )?Network Status[ \t]*:/i),
  };
}

export function parseApexNoridianResult(
  eligibility: string | ReturnType<typeof readApexNoridianPartB>,
  benefits: BenefitDetails,
  transactionId: string,
  today = new Date(),
  primaryPlan: ApexNoridianPrimaryPlan = {},
  stays: ApexNoridianStay[] = [],
): ApexNoridianResult {
  const hmo = benefits["HMO/MA"];
  const hmoPeriods = readHmoPeriods(hmo);
  const { network: partBNetwork, ...partB } = typeof eligibility === "string"
    ? readApexNoridianPartB(eligibility, today)
    : eligibility;
  const network = partBNetwork || field(hmo, /(?:Provider )?Network Status[ \t]*:/i);
  const normalizedNetwork = network.toLowerCase().replace(/[-\s]+/g, "");
  const networkNote = ["innetwork", "inn"].includes(normalizedNetwork) ? "In-Network"
    : ["outofnetwork", "oon"].includes(normalizedNetwork) ? "Out-of-Network" : "";
  const result = {
    ...partB,
    "Transaction ID": transactionId,
    "HMO/MA": hmo,
    "HMO/MA Effective Date": hmoPeriods.map(({ start }) => start || "-").join("\n"),
    "HMO/MA Termination Date": hmoPeriods.map(({ end }) => end || "-").join("\n"),
    MSP: benefits.MSP,
    "Hospital/SNF": benefits["Hospital/SNF"],
  };
  return { ...result, Notes: buildApexNoridianNotes(result, hmoPeriods, today, primaryPlan, hospitalSnfNote(stays, today), networkNote) };
}
