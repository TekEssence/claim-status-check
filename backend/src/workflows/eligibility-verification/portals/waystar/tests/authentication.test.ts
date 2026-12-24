import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright";
import type { Page } from "playwright-core";
import { classifyWaystarLoginPage, fillWaystarVerificationAnswer, handleOptionalProfileUpdate, isWaystarAdditionalAuthenticationPending, submitPaymentEobAdditionalAuthentication } from "../portal";
import { WAYSTAR_SELECTORS } from "../selectors";

const executablePath = [process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, chromium.executablePath(),
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find((path) => path && existsSync(path));

test("verification answer is entered without surrounding or invisible spaces", { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<input type="text">');
    await fillWaystarVerificationAnswer(page, " \u200BSampleAnswer\uFEFF ");
    assert.equal(await page.locator("input").inputValue(), "SampleAnswer");
  } finally {
    await browser.close();
  }
});

test("classifies hosted login interstitials without returning page contents", { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent("<main>Verify you are human</main>");
    assert.equal(await classifyWaystarLoginPage(page), "browser-challenge");
    await page.setContent("<main>Access denied</main>");
    assert.equal(await classifyWaystarLoginPage(page), "access-denied");
    await page.setContent('<input id="loginName">');
    assert.equal(await classifyWaystarLoginPage(page), "login-form");
    await page.setContent('<button id="btnVerify">Verify</button>');
    assert.equal(await classifyWaystarLoginPage(page), "additional-authentication");
  } finally {
    await browser.close();
  }
});

test("Verify waits for the authenticated page", { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<input type="text" value="sample"><button id="btnVerify">Verify</button>
      <script>document.querySelector('#btnVerify').onclick = () => {
        setTimeout(() => document.querySelector('input').remove(), 300);
      };</script>`);
    await submitPaymentEobAdditionalAuthentication(page, page.locator("#btnVerify"));
    assert.equal(await page.locator("input").count(), 0);
  } finally {
    await browser.close();
  }
});

test("Verify reports a portal rejection without exposing its text", { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<input type="text" value="sample"><button id="btnVerify">Verify</button>
      <div role="alert" hidden>Sample rejection detail</div>
      <script>document.querySelector('#btnVerify').onclick = () => {
        document.querySelector('[role=alert]').hidden = false;
      };</script>`);
    await assert.rejects(
      submitPaymentEobAdditionalAuthentication(page, page.locator("#btnVerify")),
      /^Error: Waystar displayed an answer validation error\.$/,
    );
  } finally {
    await browser.close();
  }
});

test("Verify detects Waystar's inline answer error and does not submit again", { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<input type="text" value="sample"><button id="btnVerify">Verify</button>
      <span hidden>Error validating answer.</span>
      <script>window.submitCount = 0; document.querySelector('#btnVerify').onclick = () => {
        window.submitCount += 1;
        document.querySelector('span').hidden = false;
      };</script>`);
    await assert.rejects(
      submitPaymentEobAdditionalAuthentication(page, page.locator("#btnVerify")),
      /^Error: Waystar displayed an answer validation error\.$/,
    );
    assert.equal(await page.evaluate(() => (window as typeof window & { submitCount: number }).submitCount), 1);
  } finally {
    await browser.close();
  }
});

function pageWithVisibleSelectors(...visible: string[]): Page {
  return {
    locator: (selector: string) => ({
      first: () => ({ isVisible: async () => visible.includes(selector) }),
    }),
  } as unknown as Page;
}

test("dashboard search boxes do not cause a false authentication failure", async () => {
  assert.equal(await isWaystarAdditionalAuthenticationPending(pageWithVisibleSelectors(
    WAYSTAR_SELECTORS.navigation.eligibility,
    WAYSTAR_SELECTORS.additionalAuth.answer,
  )), false);
});

test("authenticated account header takes precedence over dashboard text inputs", async () => {
  assert.equal(await isWaystarAdditionalAuthenticationPending(pageWithVisibleSelectors(
    ".header-account-search-text",
    WAYSTAR_SELECTORS.additionalAuth.answer,
  )), false);
});

test("an unanswered challenge remains pending", async () => {
  assert.equal(await isWaystarAdditionalAuthenticationPending(pageWithVisibleSelectors(
    WAYSTAR_SELECTORS.additionalAuth.answer,
  )), true);
});

test("optional Waystar profile update is skipped before dashboard navigation", async () => {
  const clickedLabels: string[] = [];
  const page = {
    frames: () => [{
      url: () => "https://mgmt.zirmed.com/ExternalUserManagement/ProfileUpdate/Index",
      evaluate: async (_callback: unknown, label: string) => {
        clickedLabels.push(label);
        return label === "Get Started" || label === "Skip This Step";
      },
    }],
    waitForLoadState: async () => {},
    locator: () => ({ first: () => ({ isVisible: async () => false }) }),
  } as unknown as Page;

  await handleOptionalProfileUpdate(page);

  assert.deepEqual(clickedLabels, ["Get Started", "Skip This Step"]);
});
