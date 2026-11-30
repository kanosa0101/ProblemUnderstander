import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const { validateDatabaseQueryParams } = await import("../scripts/database-query-validation.mjs").catch(() => ({}));

test("Europe PMC full-text queries require valid locator terms before database execution", () => {
  assert.equal(typeof validateDatabaseQueryParams, "function");
  assert.throws(
    () => validateDatabaseQueryParams({ operation: "europepmc_fulltext_search", term: "LST1" }),
    /requires 1 to 12 locatorTerms/i,
  );
  assert.throws(
    () => validateDatabaseQueryParams({ operation: "europepmc_fulltext_search", term: "LST1", locatorTerms: [" "] }),
    /non-empty strings/i,
  );
  assert.throws(
    () => validateDatabaseQueryParams({ operation: "europepmc_fulltext_search", term: " ", locatorTerms: ["LST1"] }),
    /requires term/i,
  );
  assert.throws(
    () => validateDatabaseQueryParams({ operation: "europepmc_fulltext_search", term: "LST1", locatorTerms: Array(13).fill("term") }),
    /requires 1 to 12 locatorTerms/i,
  );
  assert.equal(
    validateDatabaseQueryParams({ operation: "europepmc_fulltext_search", term: "LST1", locatorTerms: ["LST1", "CD14"] }),
    true,
  );
  assert.equal(validateDatabaseQueryParams({ operation: "pubmed_candidates", term: "LST1" }), true);
});

test("the model-facing literature query contract favors compact terms and declares Europe PMC locators", () => {
  const extension = readFileSync(resolve(import.meta.dirname, "../src/bioproblem/extension.ts"), "utf8");
  const reference = readFileSync(resolve(import.meta.dirname, "../.pi/skills/problem-understander-workflow/WORKFLOW_REFERENCE.md"), "utf8");
  assert.match(extension, /compact biomedical query, not the full natural-language question/u);
  assert.match(extension, /For europepmc_fulltext_search, term and 1–12 locatorTerms are required/u);
  assert.match(reference, /start with the exact symbol and at most one context term/u);
});
