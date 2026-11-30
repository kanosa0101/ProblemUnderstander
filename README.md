# ProblemUnderstander

ProblemUnderstander helps researchers make progress when a new research problem is still unclear. Give it the research question, experimental background, current observations and available materials. It organizes the study around that context, investigates relevant sources, prepares suitable analysis capabilities, and continues the conversation as the research direction develops.

## What it does

- Keeps each research problem, its background, open questions, evidence and analysis history in a persistent local workspace.
- Searches biological databases and prepares source-indexed paper resources for the current question.
- Builds or reuses validated paper methods when an analysis needs them.
- Connects answers to the relevant study conditions, source locations and actual method outputs.
- Starts answers with the researcher's request, follows its requested order and keeps routine replies concise.
- Uses one reply-preparation pass to check requested-item coverage and source bindings together. It repeats the check only when the source, context or answer coverage actually fails.

## Install

Requirements: Node.js 22.19 or later, Python 3.11 or later, Git with Bash available to Pi's shell tool, and a model provider that supports tool calls. Docker with Linux containers is needed for validated containerized methods.

From the extracted project directory, run:

```powershell
npm ci
npm run setup
npm run pi
```

The setup command creates a local Python environment and installs the pinned preparation dependencies. Pi asks you to trust the project directory on first launch. Sign in with `/login`, choose a tool-calling model with `/model`, then save it as the default with `Ctrl+S`.

The complete installation and first-question guide is [here](docs/GETTING_STARTED.zh-CN.md).

## Start the web interface

After configuring Pi, exit the CLI and run:

```powershell
npm start
```

Open http://127.0.0.1:8787. The interface binds to the local machine. Use `npm run pi` for the CLI.

## Begin a study

Describe what you are studying, what has been observed, the experimental conditions, what remains unclear and which materials are available. For example:

> I have single-cell measurements from stimulated fibroblasts. Responses differ across cells, and I am unsure which differences reflect biology or measurement. The samples are human primary fibroblasts, measured four hours after stimulation against untreated controls. I have a count matrix and sample metadata. Help me understand what the current data support and choose a useful next analysis.

The system creates a research record and prepares the sources and methods needed for the question. Continue in the same conversation to ask follow-up questions, add observations or change experimental conditions. A new installation starts with an empty local workspace.

## Local data and development

Research state and generated artifacts stay under `.bioproblem/`. Model credentials stay in Pi's user configuration or the host environment. They are not included in the project or container images.

```powershell
npm run check
npm test
```

See [Architecture](docs/ARCHITECTURE.md), [Reply design](docs/REPLY_DESIGN.md), [Usage](docs/USAGE.md), [Development](docs/DEVELOPMENT.md) and [third-party notices](THIRD_PARTY_NOTICES.md).
