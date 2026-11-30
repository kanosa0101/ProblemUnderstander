# Third-party components

The project-specific workflow and adapters are under `src/`, `scripts/` and `.pi/`. Upstream components retain their own terms.

## Pi and its integrations

The exact versions of `@earendil-works/pi-coding-agent`, `@earendil-works/pi-mcp`, `pi-subagents`, `pi-web-ui` and `typebox` are pinned in `package-lock.json`. Their source distributions and license notices are installed through npm; they are not copied into this repository.

## GeneAgent database interfaces

`vendor/GeneAgent/apis/` contains the biological database interfaces used by the adapter. Source project: https://github.com/ncbi-nlp/GeneAgent.

The original [National Library of Medicine public-domain notice](vendor/GeneAgent/LICENSE) is included. GeneAgent benchmark datasets, generated outputs and notebooks are not included.

## Paper2Agent preparation components

`vendor/Paper2Agent/skills/paper2agent/` contains the source-reading helpers and repository-to-method preparation workflow needed by the application. Source project: https://github.com/jmiao24/Paper2Agent.

The original [MIT license](vendor/Paper2Agent/LICENSE) is included. The imported method-workflow baseline is recorded as upstream commit `8c2d059165ef8cdcb70dbea76655b9c2b55b38e6`; pinned helper hashes are checked by the host adapters. Upstream research figures, paper assets and tutorial result packages are not included.
