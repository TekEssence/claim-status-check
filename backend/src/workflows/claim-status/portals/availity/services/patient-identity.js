"use strict";

function extractBracketedPatientId(value) {
  return String(value || "").match(/\[\s*([^\]]+?)\s*]/)?.[1]?.replace(/[^a-z0-9]/gi, "").toUpperCase() || "";
}

function normalizeFullPatientName(value) {
  const name = String(value || "").replace(/\[[^\]]*\]/g, "").trim();
  const parts = name.split(",");
  const orderedName = parts.length === 2 ? `${parts[1]} ${parts[0]}` : name;
  return orderedName.toUpperCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function patientNamesMatch(inputName, portalName) {
  const expected = normalizeFullPatientName(inputName);
  return Boolean(expected) && expected === normalizeFullPatientName(portalName);
}

module.exports = { extractBracketedPatientId, patientNamesMatch };
