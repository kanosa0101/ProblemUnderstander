---
name: paper-method-preparation
description: Coordinate reusable source-bound method construction using the existing repository conversion workflow and ProblemUnderstander runtime bindings.
---

# Paper Method Preparation

Method preparation may be triggered proactively by relevant, reusable code discovered in a selected paper, or later by a concrete analysis request. It does not require knowing future QA. Construction uses source examples; current-problem execution is a separate step.

## Assess before deciding

For each selected paper, including an existing resource-only package:

1. Inspect the original Methods, code/data availability statements and the relevant supplementary inventory. Follow the author-linked repository, software documentation or data accession when present. If no implementation is linked, make a focused search by the exact paper identity for author-linked code. Do not infer absence from `not_provided`, a missing local package file or a search snippet. Bound any negative finding to the sources actually checked; inaccessible or uninspected material stays unknown.
2. For a bound paper, call `bioproblem_record_method_assessment` with the current problem/context and per-operation decisions; it saves the paper identity, manifest hash and actual time in `methodAssessments`. Use `checkedSources` entries for methods, availability, supplements and implementation discovery: source path/URL, locator, observation and check status (`inspected`, `inaccessible` or `not_checked`). An inaccessible URL is a retrieval attempt, not an inspected source. No hand-written JSON file is required. Standalone builders may retain `method-opportunities.json` in existing source-discovery artifacts and hand the findings to the parent for binding/recording. Do not copy another problem's conclusion; reassess relevance for the current context. Read `summary.methodPreparation` before final reply; missing assessments and unregistered planned methods block preparation, while explicit partial/defer or scoped unavailability remain visible gaps.
3. List candidate operations separately, with source entrypoint/documentation, repository/revision/license if available, relevance, required inputs, public examples, execution feasibility and precise blockers. Keep code availability, original study-data availability and user-data availability separate. A missing original cohort does not prevent constructing an implementation with a suitable public example. Small sample size or exploratory findings limit scientific conclusions, not algorithm reusability.
4. Decide per operation using the table below. Save reasons and later triggers. The paper-level summary must not hide a feasible operation behind another blocked operation. If no computational operation is found, record the inspected scope and why the procedures are wet-lab-only; do not invent an algorithm to fill a tool count.

| Decision | Required basis | Next action |
|---|---|---|
| `reuse` | Matching published implementation and validation hashes | Bind capability; use current inputs only for a current analysis |
| `build_now` | Relevant reusable implementation, usable example inputs and feasible verification | Use the existing construction and acceptance workflow below |
| `defer` | Candidate or source inspection incomplete, blocked, costly or currently weakly relevant | Preserve what was checked, blocker and trigger; do not call unknown code unavailable |
| `unavailable` | Inspected sources establish no accessible executable implementation for the candidate, or no computational candidate in the inspected scope | State this bounded finding and how new code/data could reopen it |

The assessment is an Agent-authored discovery artifact, not an automatic semantic validator or method-readiness certificate. Never use it instead of construction/verification. No future QA access is needed to make these decisions.

Set `assessmentStatus` to `complete` only when all four source categories were inspected; otherwise use `partial` with an explicit deferred discovery step or candidate. A complete wet-lab-only assessment can have an empty operations list and a scoped summary. `build_now`/`reuse` must name the intended toolName; final preparation checks that exact tool against current validated registration, not just a planned operation count.

## Construct and verify

Before method work, read [METHOD_REFERENCE.md](METHOD_REFERENCE.md) for the host adapter and manifest contract. Method generation uses the existing repository conversion workflow directly:

1. Discover a suitable published capability before building. Otherwise create/resume one persistent build task; problem metadata is optional.
2. Run `node scripts/paper_method_workflow.mjs instructions start` and read the returned original instructions. Use the task's `method-project/` as PROJECT_ROOT. Load original role/stage files as directed, including language routing, selection, runtime and delivery.
3. Coordinate environment/scanner, original source execution, thin implementation, fresh independent verification, MCP integration, clean runtime and ZIP relocation acceptance with Pi child sessions. Preserve actual lifecycle records, upstream file layout and phase gates. No fixed tool-count cap; choose independently useful source-backed operations and report omissions.
4. Follow the reference's Docker/input/export adaptation. Do not write a new MCP testing framework or replace scientific source with invented algorithms. All selected tools require real reference comparison and calls; updated code requires re-verification.
5. New task checkpoints invoke the unchanged workflow checker. Complete the original delivery contract before runtime_validation passes. Original records plus ProblemUnderstander manifest/comparison/source-review contracts are required before publication.
6. Publish the reusable capability; bind it to the current problem; execute on that problem's inputs when there is a current analysis task and suitable data, otherwise retain verified example-based readiness. Another problem reuses it with its own Claim, ToolRun and output. Technical execution is not biological proof.
7. Preserve failed/blocked branches and precise next steps. Resource readiness alone does not finish a requested computation. Never fabricate missing lifecycle/verification records for old builds.

## Verify the service path before declaring readiness

- Alongside native numerical examples, exercise the published schema, artifact export and parent collection path on public examples or clearly synthetic fixtures. Native workflow children and direct children must both be observed and registered once, including across session restore. A ZIP or ready manifest alone does not establish this integration.
- Make reusable outputs sufficiently structured: separate named components, membership/source columns, units, counts and input/background scope when the method naturally produces them. Do not hardcode future questions, private gold or current-problem answers into a capability. A merged boolean cannot substitute for separately requested component membership.
- Repeated identical calls now reuse a completed ToolRun only after method/model/arguments/context/input/output checks; the original execution ID and time remain. Re-associate that original run with new Claims rather than rerunning to obtain ownership. Use forceNew for an intentional replicate, refreshed external observation or other explicitly fresh calculation; do not count reused outputs as a replicate.
- Prepare a compact source map of actual experimental conditions, comparisons, readouts, locators and limitations where relevant, tied to exact source hashes. It is a navigation aid, not preapproved scientific conclusions. Query acceptance and statement review still use the actual source, Claim and current context; a source/index update invalidates old applicability.
