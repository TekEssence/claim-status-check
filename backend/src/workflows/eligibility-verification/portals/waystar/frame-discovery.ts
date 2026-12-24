import type { Frame, Page } from "playwright-core";
import { WAYSTAR_SELECTORS } from "./selectors";

/**
 * Frame discovery for Waystar.
 *
 * Waystar normally renders DDE in the main document, but some payer flows put
 * the inquiry and/or the eligibility response in a child frame. Inquiry
 * controls and response content must be discovered independently: after the
 * payer responds the inquiry controls may disappear, so we cannot rely on the
 * inquiry-control selector to find the response document.
 */
export const WAYSTAR_INQUIRY_CONTROL_SELECTOR = [
  WAYSTAR_SELECTORS.inquiry.payerInput,
  WAYSTAR_SELECTORS.inquiry.payerSelect,
].join(", ");

const WAYSTAR_RESPONSE_SELECTOR = [
  "#id_InquiryStatus",
  ".SectionHeader",
  ".SectionContents",
  "#btnUpdateInquiry",
].join(", ");

export type WaystarFrameSnapshot = {
  url: string;
  name: string;
  detached: boolean;
  readyState: string;
  title: string;
  bodyText: string;
  activeCoverageText: string;
  sectionHeaderCount: number;
  sectionContentsCount: number;
  hasUpdateInquiryButton: boolean;
  hasLoginField: boolean;
  href: string;
};

type RawWaystarFrameSnapshot = Omit<
  WaystarFrameSnapshot,
  "url" | "name" | "detached"
>;

const inquiryFrames = new WeakMap<Page, Frame>();
const responseFrames = new WeakMap<Page, Frame>();

function isFrameAttached(frame: Frame): boolean {
  return !frame.isDetached();
}

export function activeInquiryFrame(page: Page): Frame | undefined {
  const frame = inquiryFrames.get(page);
  if (frame && isFrameAttached(frame)) return frame;
  if (frame) inquiryFrames.delete(page);
  return undefined;
}

export function activeResponseFrame(page: Page): Frame | undefined {
  const frame = responseFrames.get(page);
  if (frame && isFrameAttached(frame)) return frame;
  if (frame) responseFrames.delete(page);
  return undefined;
}

/** Forget a previous response before a new inquiry is submitted. */
export function clearResponseFrame(page: Page): void {
  responseFrames.delete(page);
}

export async function findInquiryFrame(page: Page): Promise<Frame | null> {
  for (const frame of page.frames()) {
    if (!isFrameAttached(frame)) continue;
    if (await frame.locator(WAYSTAR_INQUIRY_CONTROL_SELECTOR).first().isVisible().catch(() => false)) {
      return frame;
    }
  }
  return null;
}

export async function rememberInquiryFrame(page: Page): Promise<Frame | null> {
  const frame = await findInquiryFrame(page);
  if (!frame) return null;
  if (frame === page.mainFrame()) inquiryFrames.delete(page);
  else inquiryFrames.set(page, frame);
  return frame;
}

/** Runs inside the page/frame; must not reference Node.js scope. */
function readWaystarFrameSnapshot(): RawWaystarFrameSnapshot {
  const activeCoverageText =
    document.querySelector("#id_InquiryStatus")?.textContent?.trim() || "";
  const bodyText = document.body?.innerText || "";
  return {
    readyState: document.readyState,
    title: document.title || "",
    bodyText: bodyText.slice(0, 20000),
    activeCoverageText,
    sectionHeaderCount: document.querySelectorAll(".SectionHeader").length,
    sectionContentsCount: document.querySelectorAll(".SectionContents").length,
    hasUpdateInquiryButton: Boolean(document.querySelector("#btnUpdateInquiry")),
    hasLoginField: Boolean(document.querySelector("#loginName")),
    href: typeof location !== "undefined" ? location.href : "",
  };
}

export function waystarFrameHasEligibilityResponse(
  snapshot: Pick<
    WaystarFrameSnapshot,
    "bodyText" | "activeCoverageText" | "sectionHeaderCount" | "hasLoginField"
  >,
): boolean {
  if (snapshot.hasLoginField) return false;
  const text = `${snapshot.activeCoverageText}\n${snapshot.bodyText}`;
  return (
    snapshot.sectionHeaderCount > 0 ||
    /\b(?:active|inactive)\s+coverage\b/i.test(text) ||
    /coverage details/i.test(text) ||
    /\b(?:failed at payer|subscriber not found)\b/i.test(text)
  );
}

export function waystarResponseFrameScore(
  snapshot: Omit<WaystarFrameSnapshot, "url" | "name" | "detached">,
): number {
  if (!waystarFrameHasEligibilityResponse(snapshot)) return 0;
  const text = `${snapshot.activeCoverageText}\n${snapshot.bodyText}`;
  let score = 1;
  if (/\b(?:active|inactive)\s+coverage\b/i.test(text)) score += 10;
  if (/coverage details/i.test(text)) score += 5;
  if (snapshot.hasUpdateInquiryButton) score += 2;
  score += Math.min(snapshot.sectionHeaderCount, 20);
  return score;
}

/**
 * Find the frame that currently owns the eligibility response. Response
 * markers are checked per frame so this works even after the inquiry controls
 * have disappeared, or when the response is rendered in a child frame.
 */
export async function findResponseFrame(page: Page): Promise<Frame | null> {
  let bestFrame: Frame | null = null;
  let bestScore = 0;

  for (const frame of page.frames()) {
    if (!isFrameAttached(frame)) continue;
    try {
      const raw = (await frame.evaluate(readWaystarFrameSnapshot)) as RawWaystarFrameSnapshot;
      const snapshot: WaystarFrameSnapshot = {
        ...raw,
        url: frame.url(),
        name: frame.name(),
        detached: frame.isDetached(),
      };
      const score = waystarResponseFrameScore(snapshot);
      if (score > bestScore) {
        bestScore = score;
        bestFrame = frame;
      }
    } catch (error) {
      console.log(
        `[DEBUG] findResponseFrame: could not inspect ${describeFrame(frame)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  return bestFrame;
}

export async function rememberResponseFrame(page: Page, frame: Frame): Promise<void> {
  if (isFrameAttached(frame)) responseFrames.set(page, frame);
}

export function describeFrame(frame: Frame): string {
  return `name="${frame.name()}" url="${frame.url() || "about:blank"}" detached=${frame.isDetached()}`;
}

export function describePageFrames(page: Page): string {
  return page.frames()
    .map((frame) => `${frame === page.mainFrame() ? "main" : "child"}=${describeFrame(frame)}`)
    .join(" | ");
}

/**
 * Logs every Playwright frame plus the response markers found in each one.
 * Safe to call while the page is loading; inspection errors are logged with
 * their full stack and do not interrupt the automation.
 */
export async function logWaystarFrameDiagnostics(page: Page, label: string): Promise<void> {
  console.log(`[DEBUG] ${label}: page.url=${page.url() || "about:blank"}`);
  for (const [index, frame] of page.frames().entries()) {
    const role = frame === page.mainFrame() ? "main" : "child";
    const base = `frame ${index} (${role}) ${describeFrame(frame)}`;
    if (!isFrameAttached(frame)) {
      console.log(`[DEBUG] ${base}`);
      continue;
    }
    try {
      const raw = (await frame.evaluate(readWaystarFrameSnapshot)) as RawWaystarFrameSnapshot;
      const responseMarkers = await frame
        .locator(WAYSTAR_RESPONSE_SELECTOR)
        .count()
        .catch(() => -1);
      console.log(
        `[DEBUG] ${base} readyState=${raw.readyState} title="${raw.title}" ` +
          `responseMarkers=${responseMarkers} sectionHeaders=${raw.sectionHeaderCount} ` +
          `sectionContents=${raw.sectionContentsCount} ` +
          `activeCoverage="${raw.activeCoverageText.slice(0, 80)}" ` +
          `bodyLength=${raw.bodyText.length}`,
      );
    } catch (error) {
      console.log(
        `[DEBUG] ${base} inspection failed: ${
          error instanceof Error ? error.stack || error.message : String(error)
        }`,
      );
    }
  }
}
