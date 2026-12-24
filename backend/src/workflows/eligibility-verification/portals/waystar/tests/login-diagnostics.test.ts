import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright";
import type { Page } from "playwright-core";
import { captureWaystarLoginErrorScreenshot } from "../login-diagnostics";

const executablePath = [process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, chromium.executablePath(),
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find((path) => path && existsSync(path));

test("authentication screenshot masks all editable fields", async () => {
  const maskLocator = {};
  const page = {
    url: () => "https://example.com/AdditionalAuthentication",
    locator: (selector: string) => {
      assert.equal(selector, "input, textarea, select, [contenteditable='true']");
      return maskLocator;
    },
    screenshot: async (options: { mask: unknown[]; maskColor: string }) => {
      assert.deepEqual(options.mask, [maskLocator]);
      assert.equal(options.maskColor, "#000000");
      return Buffer.from("masked screenshot");
    },
  } as unknown as Page;
  assert.ok(await captureWaystarLoginErrorScreenshot(page));
});

test("captures the authentication error with form fields masked", { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<input type="text" value="sample"><button id="btnVerify">Verify</button><span>Error validating answer.</span>');
    const screenshot = await captureWaystarLoginErrorScreenshot(page);
    assert.ok(screenshot && screenshot.length > 0);
  } finally {
    await browser.close();
  }
});

test("does not capture an inquiry page that may contain patient information", { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<input id="SbrId" value="sample">');
    assert.equal(await captureWaystarLoginErrorScreenshot(page), null);
  } finally {
    await browser.close();
  }
});
