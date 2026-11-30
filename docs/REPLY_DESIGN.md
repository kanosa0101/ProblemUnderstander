# Reply design

ProblemUnderstander is being shaped around a common failure in early-stage research conversations: the system can complete many internal steps while missing the result the researcher asked for. Reply relevance is therefore treated as a workflow requirement, not a final formatting pass.

## One request, one focused path

At the start of a turn, the Agent identifies whether the researcher wants an explanation, a status update, source investigation, data analysis or a next-step plan. It uses the active research record and does only the work needed for that request. A biological topic alone does not trigger a full literature review or method build.

## One reply-preparation pass

The ordinary path brings three checks together:

1. Quote the requested deliverables from the current message.
2. Map each deliverable to the answer passage, or to the specific item that is blocked.
3. Attach concise source checks to new scientific statements and prepare the final answer from the current research state.

The Agent submits these together through `bioproblem_prepare_reply`. It no longer needs a separate delivery-contract call before research and a separate explanation-review call before answering. The saved state retains the request coverage and source-review records for later work.

## Answer shape

The answer begins with the result the researcher requested and follows the request's order. Routine responses use one to three connected paragraphs. A list is used when the requested result has separate items, comparisons or actions. Internal Claims and review operations stay in the research record instead of becoming visible headings.

## Focused recovery

When preparation identifies a real source, context or coverage failure, the Agent corrects that item and prepares the reply once more. It does not repeat completed searches or rewrite the entire response through a generic review loop. If the same check still fails, it gives the concrete blocker.

## Research record

The concise answer format does not weaken source binding. Scientific statements remain attached to the active Claim and eligible Evidence or an actual method ToolRun. A source-bound receipt confirms the recorded links and current state; the Agent still has to interpret the paper's experiment, comparison, readout and conditions correctly.
