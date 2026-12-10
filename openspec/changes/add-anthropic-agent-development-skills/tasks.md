## 1. Import and adapt

- [x] Vendor `claude-api` at the reviewed commit with a byte manifest and
      provenance, and mark its four scanner-annotated files.
- [x] Add the six explicit-only launchers with Codex metadata.
- [x] Vendor `single-agent-loop` and `session-report` with overlays, Codex
      metadata, licenses, manifests and provenance.
- [x] Record source audit entries, inventory, routing and the maintenance
      log, and git-ignore `.claude/hillclimb/`.

## 2. Verify

- [x] Add the structural test and regenerate runtime mirrors.
- [x] Run skill sync verification, the docs tests, OpenSpec validation and
      the fast CI preflight.
