# Architecture

ProblemUnderstander is a local research application built on the Pi session, extension, subagent and tool runtimes. Its central object is a continuing research problem, not a single prompt or report.

## Research lifecycle

1. **Establish the problem.** Record the research question, experimental background, observations, available materials and unresolved points with their input sources.
2. **Develop the research direction.** Turn the current question into a small set of explicit, open Claims. Keep conditions and unknowns attached to the Claims they affect.
3. **Gather relevant information.** Query biological databases and prepare source-indexed papers. Treat delegated paper findings as candidates until their source locations and study conditions are checked.
4. **Prepare and run analysis.** Reuse or prepare a paper method, validate its executable capability, then run it only on inputs belonging to the active problem.
5. **Answer the current request.** Lead with the requested result, keep the explanation in the user's order, and bind scientific statements to eligible evidence or actual method outputs. Coverage and source checks are recorded during one reply-preparation call.
6. **Continue with the researcher.** Save new observations or conditions, review affected Claims, and update the next research action without losing the earlier context.

## Main components

- `src/bioproblem/extension.ts` exposes the research tools, maintains problem state and prepares source-bound answers.
- `src/bioproblem/paper_agents/` stores publication, registration, source reading and method runtime logic.
- `.pi/skills/` defines the research, paper-resource and method-preparation workflows.
- `.pi/agents/` defines the paper builder, query and method-review roles.
- `scripts/` provides setup, database and paper-source preparation utilities.
- `vendor/` contains upstream components and their notices.
- `.bioproblem/` holds local research state, prepared capabilities and generated analysis artifacts; it is ignored by Git.

## Reply design

The answer is written for the researcher's present request. Coverage review and source checks share one tool call, so a routine reply does not need a separate contract step and a separate explanation-review step. The normal format is a few connected paragraphs. Headings and lists are used when the request itself has distinct deliverables. The system permits one focused correction after a real validation failure, then preserves the blocker instead of looping through repeated generic rewrites.

The reply gate checks state fingerprints, active source bindings, method artifacts, citations and exact rendered text. Those checks establish that the answer is connected to the saved record; they do not independently verify scientific meaning. The model still has to read the source comparison, condition, readout and statistical contrast correctly.

## State boundaries

Each problem keeps its own background, Claims, Evidence, ToolRuns and analysis inputs. Paper capabilities can be reused within the installation, while their applicability and scientific conclusions are assessed separately for each problem. The Pi transcript is conversation history; `.bioproblem/` is the research record. Backups of ongoing work should preserve both and retain external data referenced by saved paths.
