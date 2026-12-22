"use strict";

const logger = require("../utils/logger");
const { generateTotp } = require("../utils/totp");
const { humanDelay, wait, withRetry } = require("../utils/browser");

const SELECTORS = {
  methodOptionAuthenticator: "input[name='choice'][value='Authenticate me using my Authenticator app']",
  methodOptionText: "input[name='choice'][value='Text me at (***) ***-0273']",
  methodContinueButton: "button:has-text('Continue')",
  codeInput: "input#code[name='code']",
  submitButton: "button:has-text('Continue')",
  invalidMessage: "text=/invalid|not valid|incorrect|expired|try again/i"
};

async function dismissPasswordExpiryReminderIfPresent(page, timeoutMs = 8000) {
  const deferButton = page.getByRole("button", { name: /^I['’]ll change my password next time$/i }).first();
  const codeInput = page.locator(SELECTORS.codeInput).first();
  const methodOptionAuthenticator = page.locator(SELECTORS.methodOptionAuthenticator).first();
  const methodOptionText = page.locator(SELECTORS.methodOptionText).first();
  const deadline = Date.now() + timeoutMs;

  do {
    // Check for password expiry reminder first
    const deferVisible = await deferButton.isVisible().catch(() => false);
    if (deferVisible) {
      try {
        await deferButton.click();
        await deferButton.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
        logger.info("Dismissed Availity password expiry reminder.");
      } catch (e) {
        logger.warn("Failed to dismiss password expiry reminder: " + e.message);
      }
      return true;
    }

    // Check what screen we're on - code input or method options
    const codeVisible = await codeInput.isVisible().catch(() => false);
    const authenticatorVisible = await methodOptionAuthenticator.isVisible().catch(() => false);
    const textVisible = await methodOptionText.isVisible().catch(() => false);

    // If any of these are visible, we're past the reminder screen
    if (codeVisible || authenticatorVisible || textVisible) {
      return false;
    }

    // Timeout check
    if (Date.now() >= deadline) {
      logger.info("Timeout reached in dismissPasswordExpiryReminderIfPresent");
      break;
    }

    await wait(250);
  } while (true);

  return false;
}

async function isVisibleQuick(page, selector, timeoutMs = 3000) {
  try {
    await page.waitForSelector(selector, { state: "visible", timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

async function verifyCodePage(page) {
  await page.waitForSelector(SELECTORS.codeInput, { state: "visible" });
}

async function waitForMfaSubmitOutcome(page, previousUrl, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const urlChanged = page.url() !== previousUrl;
    if (urlChanged) {
      return "success";
    }

    const invalidVisible = await isVisibleQuick(page, SELECTORS.invalidMessage, 500);
    if (invalidVisible) {
      return "rejected";
    }

    await wait(700);
  }

  return "timeout";
}

async function handleMfa(page, totpSecret, maxAttempts, totpTimeOffsetSeconds = 0, totpMinValidSeconds = 20, mfaConfig = {}, manualMfa = false) {
  await dismissPasswordExpiryReminderIfPresent(page);
  const directCodePage = await isVisibleQuick(page, SELECTORS.codeInput, 4000);

  if (!directCodePage) {
    const methodPage = await isVisibleQuick(page, SELECTORS.methodOptionAuthenticator, 4000);
    if (!methodPage) {
      // Try text message option
      const methodPageText = await isVisibleQuick(page, SELECTORS.methodOptionText, 4000);
      if (!methodPageText) {
        throw new Error("MFA screen not found. Expected authenticator method, text message, or code page.");
      }

      logger.info("MFA method selection page detected - selecting text message option");
      await page.click(SELECTORS.methodOptionText);
      logger.success("Selected text message MFA option");

      await humanDelay(500, 1200);
      await withRetry(
        "Submitting MFA method selection",
        async () => {
          await page.click(SELECTORS.methodContinueButton);
        },
        { retries: 2, retryDelayMs: 1200 }
      );

      await verifyCodePage(page);
    }

    logger.info("MFA method selection page detected");
    await page.click(SELECTORS.methodOptionAuthenticator);
    logger.success("Selected authenticator app MFA option");

    await humanDelay(500, 1200);
    await withRetry(
      "Submitting MFA method selection",
      async () => {
        await page.click(SELECTORS.methodContinueButton);
      },
      { retries: 2, retryDelayMs: 1200 }
    );

    await verifyCodePage(page);
  }

  let previousOtp = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await humanDelay(700, 1500);

    // If manual MFA is enabled (medrevenu), skip automatic OTP code generation
    // and wait for user to enter the code manually
    if (manualMfa) {
      logger.info(`Manual MFA enabled - waiting for user to enter OTP code manually (attempt ${attempt}/${maxAttempts})`);
      // Wait for code input to be visible, then skip code generation
      const codeInput = page.locator(SELECTORS.codeInput);
      await codeInput.waitFor({ state: "visible", timeout: 30000 }).catch(() => {
        logger.error("Code input not visible after 30 seconds in manual MFA mode");
      });
      // Clear any existing content so user can enter fresh code
      await codeInput.click();
      await codeInput.press(process.platform === "darwin" ? "Meta+A" : "Control+A").catch(() => {});
      await codeInput.press("Backspace").catch(() => {});
      logger.info("Code field cleared - please enter the OTP code now");
      // Wait for user to enter the code - we'll detect it by the code input becoming enabled/submit succeeds
      // Skip OTP code generation and submission for manual mode
      // Just wait and let the user complete the MFA
      // We'll wait for the MFA submit outcome which will detect success/failure
      const previousUrl = page.url();
      await withRetry(
        "Waiting for manual MFA code entry",
        async () => {
          // Check if we've successfully submitted (page URL changed or no invalid message)
          const outcome = await waitForMfaSubmitOutcome(page, previousUrl, 10000);
          if (outcome === "success") {
            logger.success("Manual MFA code entered successfully");
            return; // Exit the attempt loop
          }
        },
        { retries: 3, retryDelayMs: 2000 }
      );
      // If we get here, MFA might not have succeeded, continue to next attempt or throw
      logger.warn("Manual MFA - did not detect successful code entry, continuing to next attempt");
      continue;
    }

    let nowSec = Math.floor((Date.now() + totpTimeOffsetSeconds * 1000) / 1000);
    let secondsRemaining = 30 - (nowSec % 30);
    if (secondsRemaining < totpMinValidSeconds) {
      const nextWindowSettleSeconds = 3;
      const waitSeconds = secondsRemaining + nextWindowSettleSeconds;
      logger.info(`Waiting ${waitSeconds}s for next OTP window; current code has less than ${totpMinValidSeconds}s remaining`);
      await wait(waitSeconds * 1000);
      nowSec = Math.floor((Date.now() + totpTimeOffsetSeconds * 1000) / 1000);
      secondsRemaining = 30 - (nowSec % 30);
    }

    let otpCode = generateTotp(totpSecret, totpTimeOffsetSeconds, mfaConfig);
    if (previousOtp && otpCode === previousOtp) {
      await wait(12000);
      otpCode = generateTotp(totpSecret, totpTimeOffsetSeconds, mfaConfig);
    }
    previousOtp = otpCode;

    logger.success(`MFA code generated (attempt ${attempt}/${maxAttempts}, offset=${totpTimeOffsetSeconds}s, valid_for_about=${secondsRemaining}s)`);
    // Debug: check page state
    const pageUrl = page.url();
    const title = page.title();
    logger.info(`Page state - URL: ${pageUrl}, Title: "${title}"`);
    
    const codeInput = page.locator(SELECTORS.codeInput);
    // Debug: check if codeInput selector matches anything
    const count = await codeInput.count();
    logger.info(`Code input selector count: ${count}`);
    // Wait for code input to be visible
    const codeVisible = await codeInput.waitFor({ state: "visible", timeout: 15000 }).catch(() => {
      logger.error("Code input not visible after 15 seconds");
      return false;
    });
    logger.info(`Code input became visible: ${codeVisible}`);
    // Wait a moment for the field to be fully interactable
    await humanDelay(1000, 2000);
    // Check if code input is enabled and focusable
    const isVisible = await codeInput.isVisible().catch(() => false);
    const enabled = await codeInput.evaluate((el) => !el.disabled).catch(() => false);
    logger.info(`Code input state - isVisible: ${isVisible}, enabled: ${enabled}`);
    // Additional debug: check if code input has any value
    const hasValue = await codeInput.evaluate((el) => el.value).catch(() => "");
    logger.info(`Code input value: "${hasValue}"`);
    if (!isVisible || !enabled) {
      logger.warn("Code input not ready, attempting click...");
      await codeInput.click().catch(() => {
        logger.error("Failed to click code input");
      });
    }
    // Clear any existing content
    await codeInput.click();
    await codeInput.press(process.platform === "darwin" ? "Meta+A" : "Control+A").catch(() => {});
    await codeInput.press("Backspace").catch(() => {});
    // Enter the OTP code character by character with small delay
    await codeInput.pressSequentially(otpCode, { delay: 80 });
    await humanDelay(500, 1200);

    const previousUrl = page.url();
    await withRetry(
      "Submitting MFA form",
      async () => {
        await page.click(SELECTORS.submitButton);
      },
      { retries: 2, retryDelayMs: 1200 }
    );

    const outcome = await waitForMfaSubmitOutcome(page, previousUrl, 20000);
    if (outcome === "success") {
      logger.success("MFA submitted successfully");
      return;
    }

    logger.warn(outcome === "rejected" ? `MFA code rejected on attempt ${attempt}` : `MFA page still visible after attempt ${attempt}`);
  }

  throw new Error("MFA failed after configured OTP attempts.");
}

async function openMfaCodePage(page) {
  await dismissPasswordExpiryReminderIfPresent(page);
  const directCodePage = await isVisibleQuick(page, SELECTORS.codeInput, 4000);

  if (directCodePage) {
    return;
  }

  const methodPage = await isVisibleQuick(page, SELECTORS.methodOptionAuthenticator, 4000);
  if (!methodPage) {
    // Try text message option
    const methodPageText = await isVisibleQuick(page, SELECTORS.methodOptionText, 4000);
    if (!methodPageText) {
      throw new Error("MFA screen not found. Expected authenticator method, text message, or code page.");
    }

    logger.info("MFA method selection page detected - selecting text message option");
    await page.click(SELECTORS.methodOptionText);
    logger.success("Selected text message MFA option");

    await humanDelay(500, 1200);
    await withRetry(
      "Submitting MFA method selection",
      async () => {
        await page.click(SELECTORS.methodContinueButton);
      },
      { retries: 2, retryDelayMs: 1200 }
    );

    await verifyCodePage(page);
    return;
  }

  logger.info("MFA method selection page detected");
  await page.click(SELECTORS.methodOptionAuthenticator);
  logger.success("Selected authenticator app MFA option");

  await humanDelay(500, 1200);
  await withRetry(
    "Submitting MFA method selection",
    async () => {
      await page.click(SELECTORS.methodContinueButton);
    },
    { retries: 2, retryDelayMs: 1200 }
  );

  await verifyCodePage(page);
}

async function handleManualMfa(page, requestOtp, maxAttempts = 2) {
  await openMfaCodePage(page);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const otpCode = await requestOtp(attempt, maxAttempts);
    const codeInput = page.locator(SELECTORS.codeInput);
    await codeInput.click();
    await codeInput.press(process.platform === "darwin" ? "Meta+A" : "Control+A").catch(() => {});
    await codeInput.press("Backspace").catch(() => {});
    await codeInput.pressSequentially(String(otpCode || "").trim(), { delay: 80 });
    await humanDelay(500, 1200);

    const previousUrl = page.url();
    await withRetry(
      "Submitting manual MFA form",
      async () => {
        await page.click(SELECTORS.submitButton);
      },
      { retries: 2, retryDelayMs: 1200 }
    );

    const outcome = await waitForMfaSubmitOutcome(page, previousUrl, 20000);
    if (outcome === "success") {
      logger.success("Manual MFA submitted successfully");
      return;
    }

    logger.warn(outcome === "rejected" ? `Manual MFA code rejected on attempt ${attempt}` : `Manual MFA page still visible after attempt ${attempt}`);
  }

  throw new Error("Manual MFA failed after configured OTP attempts.");
}

module.exports = {
  handleMfa,
  handleManualMfa,
  dismissPasswordExpiryReminderIfPresent,
  SELECTORS
};
