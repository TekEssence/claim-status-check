import assert from "node:assert/strict";
import test from "node:test";
import { payerSearchTerms, isExactWaystarPayerMatch } from "../portal";
import { getWaystarProjectConfig, getWaystarPayerProjectConfig } from "../config/projects";

test("MedRevenue Blue Shield searches broadly but accepts only California SB542", () => {
  const config = getWaystarPayerProjectConfig(getWaystarProjectConfig("medrevenue"), "blue-shield");
  assert.deepEqual(payerSearchTerms(config.portalPayerName!, config), ["Blue Shield"]);
  assert.equal(config.requireExactPayerSuggestionCommit, true);
  assert.equal(isExactWaystarPayerMatch("Blue Shield California (SB542)", config.portalPayerName!), true);
  assert.equal(isExactWaystarPayerMatch("Blue Shield California (SB999)", config.portalPayerName!), false);
  assert.equal(isExactWaystarPayerMatch("Blue Cross California (SB040)", config.portalPayerName!), false);
  assert.equal(isExactWaystarPayerMatch("Blue Shield", config.portalPayerName!), false);
});

test("Blue Shield search override does not change other payer searches", () => {
  for (const project of ["medrevenue", "minimax"] as const) {
    for (const [payer, config] of Object.entries(getWaystarProjectConfig(project).payers ?? {})) {
      if (project === "medrevenue" && ["blue-shield", "aetna", "umr", "cigna-open-access-plus", "blue-care-hmo"].includes(payer)) continue;
      assert.equal(config.payerSearchText, undefined);
      if (config.requireExactPayerSuggestionCommit && config.portalPayerName) {
        assert.deepEqual(payerSearchTerms(config.portalPayerName, config), [config.portalPayerName]);
      }
    }
  }
});

test("Humana 61101 searches using the Humana word alone", () => {
  assert.deepEqual(payerSearchTerms("Humana(61101)"), ["humana"]);
});

test("AARP Medicare Complete never searches Waystar as UHC", () => {
  const payer = "AARP Medicare Advantage Choice Plan (87726)";
  const terms = payerSearchTerms(payer);

  assert.deepEqual(terms, ["AARP Medicare Advantage Choice Plan", payer]);
  assert.equal(terms.includes("UHC"), false);
});

test("United Healthcare 87726 continues to use the UHC search", () => {
  assert.deepEqual(payerSearchTerms("United Healthcare(87726)"), [
    "UHC",
    "United Healthcare(87726)",
  ]);
});

test("Golden Rule 37602 searches by company and commits only the exact portal payer", () => {
  const payer = "Golden Rule Insurance Company (37602)";
  assert.deepEqual(payerSearchTerms(payer), ["Golden Rule", payer]);
  assert.equal(isExactWaystarPayerMatch(payer, payer), true);
  assert.equal(isExactWaystarPayerMatch("UHC Golden Rule (37602)", payer), false);
  assert.equal(isExactWaystarPayerMatch("Golden Rule Insurance Company (99999)", payer), false);
  assert.equal(isExactWaystarPayerMatch("Golden Rule Insurance Company", payer), false);
});

test("Emblem Health 55247 searches by Emblem Health first and commits only the exact portal payer", () => {
  const payer = "Emblem Health(55247)";
  assert.deepEqual(payerSearchTerms(payer), ["Emblem Health", payer]);
  assert.equal(isExactWaystarPayerMatch(payer, payer), true);
  assert.equal(isExactWaystarPayerMatch("Emblem Health (55247)", payer), true);
  assert.equal(isExactWaystarPayerMatch("Emblem Health", payer), false);
  assert.equal(isExactWaystarPayerMatch("Emblem Health (99999)", payer), false);
});

test("HealthScope 40026 searches by HealthScope first and commits only the exact portal payer", () => {
  const payer = "HealthScope (40026)";
  assert.deepEqual(payerSearchTerms(payer), ["HealthScope", payer]);
  assert.equal(isExactWaystarPayerMatch(payer, payer), true);
  assert.equal(isExactWaystarPayerMatch("HealthScope(40026)", payer), true);
  assert.equal(isExactWaystarPayerMatch("HealthScope", payer), false);
  assert.equal(isExactWaystarPayerMatch("HealthScope (99999)", payer), false);
});
