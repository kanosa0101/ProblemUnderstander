---
name: problem-understander-workflow
description: Understand a researcher's current biological question, investigate only what is needed, and help shape the next research step.
---

# ProblemUnderstander workflow

Use this workflow automatically when a researcher gives a biological question, experimental background, observation or dataset. The continuing research problem is the main work product; a report is an optional snapshot.

## Understand the request

- For a new study, create one research problem from the question and its supplied background. For follow-up, read the active problem summary first. Resume another saved problem only when the researcher identifies it.
- Identify the requested result and order internally. Answer the actual question first. Do not turn every answer into a report, protocol or list of Claims.
- Ask for missing information only when it could change the scientific interpretation or the next action. Otherwise keep it unknown and continue.
- Preserve where each fact came from. A user statement, supplied file, database observation, paper finding, method output and model inference are different sources.

## Investigate with focus

- Read `WORKFLOW_REFERENCE.md` for the tools, source checks and context rules before research work.
- Keep Claims limited to the question being answered. Query databases, read papers or run a method only when that work helps answer the current request or form a useful next step.
- Reuse completed work when the background, sources, inputs and method settings still match. Do not repeat searches or review steps just to produce another receipt.
- Treat paper-agent findings as candidates until their source location and study conditions are checked. Keep open questions open when current sources do not resolve them.
- Use an existing validated paper method when it fits. Prepare a new one only when the current research direction needs it. Run analyses on files attached to the active problem.

## Prepare the answer

- Start with the requested conclusion, result or action. Follow the researcher's order and cover each requested part.
- Default to one to three connected paragraphs. Use a list or heading when it makes a genuine set of distinct results, comparisons or steps easier to read.
- Include only details that answer the request or change how its result should be interpreted. Do not narrate internal tool use, Claim bookkeeping or review steps.
- Keep each scientific statement attached to the relevant Claim and current evidence or actual method output. State a material unknown in plain language and keep its scope narrow.
- Call `bioproblem_prepare_reply` once with the exact quoted deliverables, their answer excerpts or blockers, and concise source checks for the statements. This performs coverage and source-binding checks together. Do not call `bioproblem_set_delivery_contract` or `bioproblem_record_explanation_review` as routine preliminary steps.
- If this combined check identifies a real source, context or coverage problem, make one focused correction and prepare again. If it still fails, state the concrete blocker and stop the retry loop.

## Preserve the research record

- Save only actual background changes, observations, evidence and method runs. Never fabricate researcher messages or scientific results.
- Keep the computation result separate from a biological interpretation. A successful method run shows what was computed; it does not establish biological causality.
- Export a Markdown report only when requested. The saved problem state remains the source for continued work.
