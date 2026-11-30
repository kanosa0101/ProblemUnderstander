# Development

Install the locked Node dependencies and Python preparation environment using the README. Run checks from the repository root.

```powershell
npm run check
npm test
```

The included tests exercise state, evidence binding, source indexing, method contracts and subagent routing using synthetic fixtures. Some optional tests explicitly skip when their external runtime is unavailable. Review the test summary for skips.

The scientific evaluation datasets, manuscript, historical model responses, prior problem workspaces and experiment orchestration scripts are intentionally outside this application repository. Tests tied to those historical deployments are also outside its default test suite. A fresh installation has no seeded paper capabilities.

Keep upstream files unchanged under `vendor/`. The runtime verifies the pinned workflow helper by hash. When updating an upstream component, review its interface and provenance together and rerun the relevant regressions.

Researcher inputs and generated results belong under the local workspace, not in test fixtures or source control. Configure providers through Pi and the host environment. The application does not need a repository copy of any developer's credentials.
