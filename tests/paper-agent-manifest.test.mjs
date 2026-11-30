import assert from "node:assert/strict";
import test from "node:test";
import { parsePaperAgentManifest } from "../src/bioproblem/paper_agents/manifest.ts";

const resource = {
  path: ".bioproblem/papers/tp53/manifest.json",
  status: "reviewed",
  sha256: "a".repeat(64),
};
const method = {
  dockerImageDigest: `sha256:${"b".repeat(64)}`,
  sourceRevision: "v1.2.3",
  toolNames: ["analyze_expression", "compare_conditions"],
  validationReportSha256: "c".repeat(64),
};
const base = {
  paperAgentId: "pa_tp53_review",
  paperId: "10.1038/s41592-025-02748-6",
  title: "A study of gene function",
  version: "1.0.0",
};
const resourceOnly = { ...base, evidenceResource: resource };
const methodOnly = { ...base, executableMethod: method };
const combined = { ...base, evidenceResource: resource, executableMethod: method };

test("accepts an evidence-resource-only manifest", () => {
  assert.deepEqual(parsePaperAgentManifest(resourceOnly), resourceOnly);
});

test("accepts a resource reviewed with limitations", () => {
  const manifest = { ...resourceOnly, evidenceResource: { ...resource, status: "reviewed_with_limitations" } };
  assert.deepEqual(parsePaperAgentManifest(manifest), manifest);
});

test("accepts a method-only manifest", () => {
  assert.deepEqual(parsePaperAgentManifest(methodOnly), methodOnly);
});

test("accepts a manifest combining evidence and executable-method capabilities", () => {
  assert.deepEqual(parsePaperAgentManifest(combined), combined);
});

test("rejects manifests with neither capability", () => {
  assert.throws(() => parsePaperAgentManifest(base), /at least one capability/);
});

test("rejects unsafe identifiers, titles, and versions", () => {
  const invalidValues = {
    paperAgentId: "../unsafe",
    paperId: "../unsafe",
    title: "unsafe\u0001title",
    version: "../unsafe",
  };
  for (const [field, value] of Object.entries(invalidValues)) {
    assert.throws(() => parsePaperAgentManifest({ ...resourceOnly, [field]: value }), new RegExp(field));
  }
});

test("rejects unsafe evidence-resource paths and unreviewed or unhashed resources", () => {
  for (const path of ["../papers/paper.pdf", "/.bioproblem/papers/paper.pdf", "C:\\papers\\paper.pdf", ".bioproblem/papers/../outside.pdf"]) {
    assert.throws(
      () => parsePaperAgentManifest({ ...resourceOnly, evidenceResource: { ...resource, path } }),
      /evidenceResource\.path/,
    );
  }
  assert.throws(
    () => parsePaperAgentManifest({ ...resourceOnly, evidenceResource: { ...resource, status: "pending_review" } }),
    /evidenceResource\.status/,
  );
  assert.throws(
    () => parsePaperAgentManifest({ ...resourceOnly, evidenceResource: { ...resource, sha256: "A".repeat(64) } }),
    /evidenceResource\.sha256/,
  );
});

test("rejects incomplete executable-method provenance and duplicate tool names", () => {
  assert.throws(
    () => parsePaperAgentManifest({ ...methodOnly, executableMethod: { ...method, dockerImageDigest: "sha256:latest" } }),
    /executableMethod\.dockerImageDigest/,
  );
  assert.throws(
    () => parsePaperAgentManifest({ ...methodOnly, executableMethod: { ...method, sourceRevision: " " } }),
    /executableMethod\.sourceRevision/,
  );
  assert.throws(
    () => parsePaperAgentManifest({ ...methodOnly, executableMethod: { ...method, toolNames: [] } }),
    /executableMethod\.toolNames/,
  );
  assert.throws(
    () => parsePaperAgentManifest({ ...methodOnly, executableMethod: { ...method, toolNames: ["run", "run"] } }),
    /executableMethod\.toolNames/,
  );
  assert.throws(
    () => parsePaperAgentManifest({ ...methodOnly, executableMethod: { ...method, validationReportSha256: "bad" } }),
    /executableMethod\.validationReportSha256/,
  );
});


