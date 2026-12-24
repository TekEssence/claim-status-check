import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import {
  findInquiryFrame,
  findResponseFrame,
  waystarFrameHasEligibilityResponse,
  waystarResponseFrameScore,
  type WaystarFrameSnapshot,
} from "../frame-discovery";
import {
  buildWaystarPageExpression,
  inspectWaystarEligibilityState,
} from "../portal";

type SnapshotInput = Omit<WaystarFrameSnapshot, "url" | "name" | "detached">;

function snapshot(overrides: Partial<SnapshotInput> = {}): SnapshotInput {
  return {
    readyState: "complete",
    title: "",
    bodyText: "",
    activeCoverageText: "",
    sectionHeaderCount: 0,
    sectionContentsCount: 0,
    hasUpdateInquiryButton: false,
    hasLoginField: false,
    href: "https://eligibility.zirmed.com/Response/123",
    ...overrides,
  };
}

test("detects an ACTIVE COVERAGE response with Coverage Details", () => {
  const response = snapshot({
    activeCoverageText: "ACTIVE COVERAGE",
    bodyText: "ACTIVE COVERAGE\nALERTS (1)\nDeductible Remaining\nCoverage Details\nPayer: Aetna\nService Dates",
    sectionHeaderCount: 3,
    sectionContentsCount: 2,
    hasUpdateInquiryButton: true,
  });
  assert.equal(waystarFrameHasEligibilityResponse(response), true);
  assert.ok(waystarResponseFrameScore(response) > 0);
});

test("does not treat an inquiry form as an eligibility response", () => {
  const inquiry = snapshot({
    bodyText: "Eligibility Inquiry\nPayer\nSubmit Inquiry\nMember ID\nDate of Birth",
  });
  assert.equal(waystarFrameHasEligibilityResponse(inquiry), false);
  assert.equal(waystarResponseFrameScore(inquiry), 0);
});

test("does not treat the login document as an eligibility response", () => {
  const login = snapshot({
    bodyText: "ACTIVE COVERAGE Coverage Details",
    activeCoverageText: "ACTIVE COVERAGE",
    sectionHeaderCount: 2,
    hasLoginField: true,
  });
  assert.equal(waystarFrameHasEligibilityResponse(login), false);
});

test("prefers the frame with the coverage outcome and rendered sections", () => {
  const outcome = snapshot({
    activeCoverageText: "ACTIVE COVERAGE",
    bodyText: "ACTIVE COVERAGE\nCoverage Details",
    sectionHeaderCount: 4,
    hasUpdateInquiryButton: true,
  });
  const sectionsOnly = snapshot({
    bodyText: "Coverage Details",
    sectionHeaderCount: 1,
  });
  assert.ok(waystarResponseFrameScore(outcome) > waystarResponseFrameScore(sectionsOnly));
});

test("finds a response in a child frame after inquiry controls disappear", {
  skip: process.env.WAYSTAR_BROWSER_TESTS !== "1",
}, async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<iframe id="response-frame"></iframe>');
    const child = page.frames().find((frame) => frame !== page.mainFrame());
    assert.ok(child);
    await child.setContent(
      '<div id="id_InquiryStatus">ACTIVE COVERAGE</div>' +
      '<div class="SectionHeader"><span class="SectionTitle">Health Benefit Plan Coverage</span></div>' +
      '<div class="SectionContents">Coverage Details</div>',
    );

    assert.equal(await findInquiryFrame(page), null);
    assert.equal(await findResponseFrame(page), child);
  } finally {
    await browser.close();
  }
});

test("eligibility poll expression is self-contained and detects the rendered response", {
  skip: process.env.WAYSTAR_BROWSER_TESTS !== "1",
}, async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(
      '<div id="id_InquiryStatus">ACTIVE COVERAGE</div>' +
      '<div class="SectionStatus">Active</div>' +
      '<div class="SectionHeader"><span class="SectionTitle">Health Benefit Plan Coverage</span></div>' +
      '<button id="btnUpdateInquiry">Update Inquiry</button>',
    );

    // This executes exactly what waitForWaystarEligibilityOutcome sends to the
    // page. A reference to an out-of-scope Node variable would throw here.
    const result = await page.evaluate(
      buildWaystarPageExpression(inspectWaystarEligibilityState, {
        overallStatusSelector: "#id_InquiryStatus",
        sectionStatusSelector: ".SectionStatus",
        sectionHeaderSelector: ".SectionHeader",
      }),
    ) as { state: string; overallStatus: string };

    assert.equal(result.state, "response");
    assert.equal(result.overallStatus, "ACTIVE COVERAGE");
  } finally {
    await browser.close();
  }
});

test("discovers inquiry controls and response content independently", {
  skip: process.env.WAYSTAR_BROWSER_TESTS !== "1",
}, async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(
      '<input id="payerText" />' +
      '<select name="Payer"></select>' +
      '<input id="SubmitInquiry" />',
    );
    assert.equal(await findInquiryFrame(page), page.mainFrame());
    assert.equal(await findResponseFrame(page), null);

    // Simulate the portal replacing the inquiry form with the payer response.
    await page.setContent(
      '<div id="id_InquiryStatus">ACTIVE COVERAGE</div>' +
      '<div class="SectionHeader"><span class="SectionTitle">Health Benefit Plan Coverage</span></div>' +
      '<button id="btnUpdateInquiry">Update Inquiry</button>',
    );
    assert.equal(await findInquiryFrame(page), null);
    assert.equal(await findResponseFrame(page), page.mainFrame());
  } finally {
    await browser.close();
  }
});

test("openEligibilityInquiry fails fast when redirected to login.zirmed.com", async () => {
  const { openEligibilityInquiry } = await import("../portal");
  let clickCount = 0;

  const mockPage = {
    url: () => "https://login.zirmed.com/ui",
    isClosed: () => false,
    addInitScript: async () => {},
    evaluate: async () => {},
    frames: () => [],
    context: () => ({
      pages: () => [mockPage],
    }),
    locator: () => ({
      count: async () => 0,
      first: () => ({
        isVisible: async () => false,
        isEnabled: async () => false,
        click: async () => {
          clickCount += 1;
        },
      }),
    }),
    waitForLoadState: async () => {},
  };

  await assert.rejects(
    () => openEligibilityInquiry(mockPage as never),
    /Waystar session expired and redirected to login \(login\.zirmed\.com\)\./,
  );
  assert.equal(clickCount, 0);
});
