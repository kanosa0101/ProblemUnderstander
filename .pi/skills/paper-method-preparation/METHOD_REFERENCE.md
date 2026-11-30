# Paper Method Preparation

Prepare a paper-level capability for the current ProblemUnderstander. A Paper Agent may provide reviewed paper resources, verified executable method tools, or both. Its persistent build task and registered capability are the main artifacts; a report is an optional derivative.

## 1. Create or resume a persistent build task

- Look for a suitable published version with `bioproblem_list_paper_agents` before constructing anything. Read the current ProblemUnderstander and Claims only when supplied; standalone capability construction requires neither.
- Start `bioproblem_create_paper_agent_build_task` with stable Paper Agent ID, paper ID, title, source reference and requested capabilities. ProblemUnderstander ID/Claim IDs are optional origin metadata. Include the repository URL and exact revision when known.
- On follow-up turns, call `bioproblem_read_paper_agent_build_task` and continue from its saved stage/artifacts rather than restarting completed work.
- Keep task files under `.bioproblem/paper-agent-builds/<task_id>/`. Record the source inventory and Paper Agent subagent result there so the workflow can resume.

## 2. Establish the sources and delegate source analysis

- Prepare paper text, figures, tables, and supplied supplements with the `paper-resource-preparation` Skill. Preserve the original package review state and limitations.
- Use an associated code repository supplied by the user or explicitly linked by the paper. A linked repository may be cloned into the task workspace when network access is available and permitted. Record its HTTPS URL and exact commit or tag. Do not infer missing code from a paper's prose or invent scientific algorithms.
- Check the repository's license, required data/model weights, hardware, network, dependencies, tutorials, examples, and expected outputs before choosing tools. If code, data, or an environment is missing, keep the resource capability and mark method construction blocked or unavailable.
- Update `source_discovery` when the paper and repository identities are recorded; attach the saved source-inventory artifact.
- Read `.pi/agents/paper-agent.md`, include its role instructions in a scoped child prompt, and use Pi Web UI's `subagent({ action: "spawn", type: "paper-agent", cwd: "<project-root>", persist: true, prompt: "..." })`. Do not pass the project agent name as `template`; that field selects a global UI template and does not load `.pi/agents/`. Pass one paper package, an optional code-repository snapshot, relevant Claims, and minimal experimental context in `build_review` mode. Wait for the returned `convId` with `subagent({ action: "wait_all", runIds: ["<convId>"], timeoutSeconds: <bounded-timeout> })`, then inspect it using `subagent({ action: "get_result", runId: "<convId>" })`. Save the returned JSON and use it to guide evidence binding and method selection. The role text and `build_review` limits are prompt-level instructions; the Web UI does not enforce the `.pi/agents/` header's tool allowlist or filesystem scope. In this mode the child is instructed to identify candidates only and not execute code or validate a method.

## 3. Execute the repository conversion workflow

The implementation source of truth is the existing conversion package, not a locally rewritten sequence. Run `node scripts/paper_method_workflow.mjs instructions start`, read ALL returned files, then read the files returned by `instructions selection`, `execution`, `implementation`, `verification`, `integration`, `runtime`, and `delivery` at the corresponding phase. For R/CLI use `instructions r` or `instructions cli` and follow its linked route-specific roles. The command returns original file paths and hashes, not substituted role text. Keep upstream attribution in development provenance, not product component names.

Use `.bioproblem/paper-agent-builds/<task_id>/method-project` as the upstream PROJECT_ROOT. Preserve its `repo/`, `src/tools/`, `reports/`, tests, `.pipeline/` and delivery layout. Record actual Pi lifecycle events in `reports/agent-runs.json` using the original schema. Bind SKILL_ROOT to the path returned by the instruction command. Do not fabricate host IDs, timestamps or hashes, or reconstruct a fictional ledger for a historical build.

Use Pi's existing `subagent` spawn/wait_all/get_result calls with persist:true. Include the original stage prompt and role instructions in each child's scoped prompt. Run environment/scanner independently, source executors next, implementers after all references, and fresh verifiers after all implementations. Limit simultaneous work to available capacity and serialize shared dependency installation. New role labels in the same child are not independence. Do not replace the original executable verifier with our additional read-only source review. Preserve the upstream bounded retries and failed attempts.

Tool selection follows independently useful tasks, public interfaces and official examples/tests. There is NO fixed one-to-three tool cap. Record each candidate's source binding, I/O, verification basis and expose/internal/merge/defer/exclude decision. Do not force a whole paper into one omnibus tool or split incidental pipeline steps just to increase the count. The current research need defines initial relevance; reusable tools must accept new inputs without problem-specific constants.

Run the original workflow gate at every handoff:

`node scripts/paper_method_workflow.mjs check <method-project> <gate>`

| ProblemUnderstander checkpoint | Original gate |
|---|---|
| method_repository_review | setup |
| reference_execution | execution |
| method_tool_adaptation | extraction |
| independent_review | verification |
| runtime_validation | complete |

New tasks automatically record `methodWorkflow: repository_conversion_v1`; their passed transitions execute the unchanged checker and reject missing/failed/stale records. Runtime completion includes project and fresh-environment real MCP calls, USAGE.md, ZIP relocation installation and delivery acceptance required by the original workflow. Run the complete gate again after final integration/adapter changes; publish only the final verified revision. The gate checks recorded consistency, not the truth of host identities or scientific results.

### Host and domain adaptation only

- Execute scientific source, environment installation, implementation tests and independent verifier calls in Docker. The host may run the read-only workflow JSON/hash helper. Translate upstream virtual-environment commands to project and fresh container environments; record actual interpreter paths, installs, dependencies and limits. Do not fake two interpreter strings to claim clean restoration. If the route cannot be run, retain a blocked branch.
- For a fresh Docker/ZIP installation, keep the newly created virtual environment in the container filesystem or a Docker volume and export the install log, environment inventory and acceptance outputs. The relocated package can remain on a read-only host bind mount; copy an upstream source tree to writable container scratch when its build hook generates files. Do not export an entire virtual environment to a Windows bind mount merely to retain evidence. Record the real fresh interpreter and installation; an existing environment is not a fresh installation.
- Mount the method project as `/project` for both genuine MCP runtime reports. For the final workflow check save `reports/workflow-runtime.json` containing `{"image":"sha256:<actual immutable Python image digest>"}`. The adapter invokes the unchanged read-only checker in that image with the project mounted at `/project`, preserving original report paths. The project and fresh environments must actually be independently restored, with distinct interpreter paths. The checker image is not itself evidence of a scientific execution. The helper does not interpret ZIP delivery report semantics; the coordinator must inspect the independent relocation test and archive binding required by the original delivery instructions.
- Preserve the upstream native reference, output comparisons, changed inputs, supported parameter tests and invalid inputs. Save ProblemUnderstander's operation contract (units, conditions, statistic, correction family, exclusions, outputs and source revision) alongside the original reports. Do not invent scientific computation or expected answers.
- The runner binds logical filenames in file arguments to mounted container paths. A tool that consumes a separate `bioproblem_input_files` mapping must declare that property in its input schema (or explicitly allow additional properties); the runner sends the mapping only to those tools. A strict original MCP tool can retain its native signature and receive the bound path directly. Preserve `logical_name` identity fields used by legacy tools. Write scratch output under `/bioproblem/output` and copy final regular files to `/bioproblem/exported-output` when mounted. Verify persisted output contents through the production container conditions; completed status without required artifacts is insufficient.
- Use `node scripts/verify_paper_method.mjs <config.json>` for production-container MCP acceptance. It invokes the existing verifier unchanged. Config: immutable image, server/cwd container paths, inputs directory, expected inventory, cases, fresh output directory, timeout/callTimeout. Run image import checks with `scripts/check_paper_method_image.mjs`; import success does not replace calls.
- Keep the final method image, source comparisons, tested code and published inventory aligned. Wrapper/export/integration changes require affected independent verification and acceptance again; do not merely refresh hashes. Copy or reference the original verified artifacts into the manifest contract below, without inventing a second success result.
- Provider credentials remain on the host; existing gateway/network policy applies. Repository algorithms never run directly on the host. Public shared inputs belong in capability/data storage; private problem results are not reusable reference material.

### Hosted prediction services

For a source implementation that uses the hosted AlphaGenome service, declare `executableMethod.externalService: "alphagenome"` in the final manifest. This optional declaration starts the existing host prediction gateway for the method run; omit it for other/offline methods. The production MCP acceptance configuration in `scripts/verify_paper_method.mjs` accepts the same `externalService` declaration. Do not pass the provider key through arguments, Docker environment, image, output or reports.

The container receives only `BIOPROBLEM_ALPHAGENOME_GRPC_ADDRESS` and `BIOPROBLEM_ALPHAGENOME_GRPC_TOKEN`. Construct the pinned official `alphagenome.models.v1.dna_client.DnaClient` with a `grpc.insecure_channel` to that address, unlimited gRPC message sizes, and metadata `[('x-bioproblem-gateway-token', token)]`. Scientific calls remain in the official SDK; the host forwards its official protobuf bytes over TLS to the provider. The host reads private credentials from its configuration and uses a Python runtime with the required gRPC/protobuf packages. `BIOPROBLEM_GATEWAY_PYTHON` can select that host interpreter.

The gateway does not impose a new request deadline. Preserve genuine caller cancellation/deadlines; do not forward gRPC's effectively infinite `time_remaining()` sentinel as a numeric upstream timeout. Record the actual SDK/model selection: an omitted `model_version` is a service default, not a frozen model-weight identity. Connectivity or metadata checks do not replace real scoring, changed-input verification and current-problem ToolRuns.
- The existing source/artifact review is an additional registry contract. It does not replace the original independent executable verification or delivery acceptance. If a required branch is blocked, retain the resource capability and report the specific unfinished phase.

### Source-specific reproducibility and output checks

For TISSUE/SpaGE source packages, keep the original scientific calls and inspect these known contracts before acceptance:

- `predict_gene_expression(random_seed=...)` seeds calibration-fold selection after the first target prediction. A reproducible caller must expose and set its NumPy seed before the call as well as passing the requested original `random_seed`; record the choice, rather than assuming the keyword controls the entire prediction.
- Preserve raw prediction interval width as `hi-lo`. A log1p-transformed or plot-clipped width is a separate visualization field and must not replace the raw exported quantity. Coverage is `1-alpha_level`.
- A held-out target may appear in predicted columns and testing results while absent from `adata.var_names`. Export using the actual result keys and test the held-out target; do not infer absence from the observation-gene index.
- Preserve cell IDs across files. Stratified filtering must align the provided group labels and call the original uncertainty-filtering implementation; do not silently create biological groups or substitute expression-level filtering.

These are source-backed adapter checks, not permission to rewrite the algorithms or bypass independent execution, fresh-runtime and publication requirements. Development provenance is recorded in `docs/REUSE_NOTES.md`.

## 4. Write the registry artifacts

Place the files under `.bioproblem/paper-agents/<paper_agent_id>/`:

- `manifest.json` with `paperAgentId`, `paperId`, `title`, and `version`.
- If paper resources are ready, add `evidenceResource` with the project-relative package `path`, review `status` (`reviewed` or `reviewed_with_limitations`), and the package file's lowercase SHA-256.
- If method tools pass validation, add `executableMethod` with `dockerImageDigest` (`sha256:` plus the exact local image ID), `sourceRevision`, `toolNames`, and the lowercase SHA-256 of `validation-report.json`.
- Write `validation-report.json` beside the manifest using this shape. Each `comparisonReportPath` and `independentVerification.reportPath` must point to a separate file beside the manifest; include that file's SHA-256. Registration reads and checks these files as well as the main validation-report hash.

```json
{
  "schemaVersion": 1,
  "paperAgentId": "paper_agent_id",
  "sourceRepository": "https://example.org/group/repository",
  "sourceRevision": "0123456789abcdef0123456789abcdef01234567",
  "dockerImageDigest": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "overallStatus": "passed",
  "toolResults": [
    {
      "toolName": "analyze_data",
      "status": "passed",
      "testCaseCount": 2,
      "comparisonReportPath": ".bioproblem/paper-agents/paper_agent_id/comparison-analyze-data.json",
      "comparisonReportSha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    }
  ],
  "independentVerification": {
    "status": "passed",
    "reportPath": ".bioproblem/paper-agents/paper_agent_id/independent-verification.json",
    "reportSha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  }
}
```

Replace every example identifier and digest with actual values. A comparison report must be JSON with `schemaVersion: 1`, the matching `paperAgentId`, `toolName`, and `sourceRevision`, `status: "passed"`, and a positive `testCaseCount`. The independent-verification report must be the fresh agent's JSON result with `schemaVersion: 1`, the matching `paperAgentId` and `sourceRevision`, `status: "passed"`, `verificationMode: "source_and_artifact_review"`, and a `verifiedToolNames` array covering every declared tool. The main validation report must match the manifest's paper agent ID, source revision, image ID, and complete declared tool list. It is not ready if any result or independent verification is missing or failed. The review is independent source/artifact inspection; it is not a fresh execution by the verifier.

## 5. Register and use the capability

- Call `bioproblem_register_paper_agent` with the current `problemId` and `paperAgentId`. Registration verifies referenced file hashes; it can keep a verified resource capability available when method validation is incomplete.
- For a method run, call `bioproblem_run_paper_method` with the current `problemId`, one or more existing `claimIds`, the registered `paperAgentId`, a declared `toolName`, JSON object arguments, and only the input files needed for that run from `.bioproblem/workspaces/<problem_id>/inputs/`.
- Inspect the returned ToolRun status, source revision, validation reference, container policy, result, and output file hashes. `blocked` means the runtime or required method capability was unavailable; `failed` means the call or tool did not complete successfully.
- The runtime provides a 480 MiB scratch tmpfs and a persistent export bind mount capped at 512 MiB total. The method must copy its final regular files to `/bioproblem/exported-output`; writing only to scratch loses the files. Inspect the saved ToolRun artifact list, file contents, sizes and SHA-256. The export proves artifact preservation, not scientific validity.
- Keep ToolRuns separate from paper Evidence. Do not create Evidence automatically or claim that executing a method supports or refutes a Claim. Bind paper locators separately and explain what the executed method actually tested.

## 6. Preserve limitations

Describe any unavailable repository, license issue, missing weights/data, unsupported GPU/network need, build failure, failed reference comparison, or unverified locator. A paper resource may still be useful when its method branch is blocked. Never label the entire Paper Agent ready if only one branch passed.
