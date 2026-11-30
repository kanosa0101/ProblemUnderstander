# Usage

## Start a study

Run `npm run pi` for the CLI or `npm start` for the local web interface. In a new conversation, describe the research question and its background in ordinary language. Include the organism, cell or tissue, treatment, comparison, time point, measured outcome and available data when known. State which part of the problem is unclear and what you hope to decide next.

The system creates a persistent research record, reviews relevant information and chooses the next useful step. It asks for clarification only when an unknown condition could change the scientific interpretation or action. If an item is unknown but does not block the work, it keeps that uncertainty visible and proceeds.

## Continue the same problem

Use the same conversation for follow-up questions, additional data or changed conditions. The system reads the active problem state, updates only the facts that changed, and reviews the affected evidence and conclusions. To continue from a new conversation, provide the saved problem ID explicitly; similar wording alone does not select an old workspace.

The default answer starts with the requested result. It follows the request's order and uses short connected paragraphs. Headings or lists are reserved for genuinely separate items such as requested comparisons or action choices. Internal Claim, source and coverage checks are combined before the reply rather than narrated as extra review steps.

## Inspect sources and analysis

Paper resources retain source locations and study conditions. A paper-agent response is a candidate until its source is checked. Analysis runs use registered paper methods and files attached to the active problem. The response links to evidence locations or generated method outputs where relevant. Method execution records describe what was computed; they do not by themselves establish a biological explanation.

Reading a paper and running its method are separate capabilities. Docker is needed for validated containerized methods. Some methods also require their own data, software, credentials or hardware; the setup guide describes the host configuration boundary.

## Local state

`.bioproblem/workspaces/` stores problem state, inputs and analysis artifacts. `.bioproblem/paper-agents/` stores registered paper capabilities, and `.bioproblem/paper-agent-builds/` stores their preparation records. Pi keeps conversation history in its user data directory.

To back up ongoing work, preserve the project-local research state, the Pi conversation and any external data referenced by saved paths. A generated report is a snapshot and does not replace the saved state.

## Model and web configuration

Pi controls the selected model and provider credentials. For a compatible provider, use Pi's user-level `models.json` and host environment as described in [Getting Started](GETTING_STARTED.zh-CN.md). No key is shipped in this project.

The web interface listens on `127.0.0.1:8787`. Set `PROBLEM_UNDERSTANDER_PORT` to choose another local port. The launcher keeps the address bound to the local machine.
