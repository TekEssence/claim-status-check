import type { Page } from "playwright-core";
import { WAYSTAR_SELECTORS } from "./selectors";

/** Capture only the pre-inquiry authentication page, with all form values hidden. */
export async function captureWaystarLoginErrorScreenshot(page: Page): Promise<Buffer | null> {
  const onAuthenticationPage = /AdditionalAuthentication/i.test(page.url()) ||
    await page.locator(WAYSTAR_SELECTORS.additionalAuth.verify).first().isVisible().catch(() => false);
  if (!onAuthenticationPage) return null;

  return page.screenshot({
    type: "jpeg",
    quality: 60,
    animations: "disabled",
    mask: [page.locator("input, textarea, select, [contenteditable='true']")],
    maskColor: "#000000",
  }).catch(() => null);
}
