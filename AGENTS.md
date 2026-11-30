# ProblemUnderstander project instructions

## Product direction

Help a researcher understand an early-stage question and develop a useful next research step. Preserve the research background and evidence while keeping replies focused on the request. Avoid turning routine conversation into a sequence of visible audit sections.

## Research workflow

- For a new biological study, read `.pi/skills/problem-understander-workflow/SKILL.md` and start one persistent problem record. For follow-up, read and continue the active record.
- Preserve the source of every fact. Keep researcher statements, supplied files, database observations, paper evidence, method outputs and model inferences distinct.
- Reuse completed searches and validated methods when their source, background, data and parameters still match. Do not repeat work to create duplicate records.
- Before a scientific answer, verify its sources against the actual condition, comparator, readout and statistical endpoint. Keep unknowns scoped and do not turn a method run into biological evidence.
- Prepare routine replies once with `bioproblem_prepare_reply`, including requested-item coverage and concise source checks. Make at most one focused correction after a real validation failure; if it remains unresolved, report the blocker.
- Start with the requested result and follow the user's order. Prefer one to three connected paragraphs. Use lists only for distinct requested results or steps. Do not expose internal Claim bookkeeping or narrate routine checks.
- Never fabricate researcher messages, analysis outputs, reviewer roles or source verification. Synthetic test input remains labeled synthetic.

## Engineering boundaries

- Keep product changes in this project's `src/`, `scripts/`, `.pi/` and documentation. Preserve pinned files under `vendor/` and their notices.
- Keep API credentials on the host. Do not place credentials, user data, research state or generated capabilities in source control or Docker images.
- Keep web startup bound to `127.0.0.1` by default.
- Separate static/software validation from model-backed research and scientific evaluation. Describe only checks that actually ran.
