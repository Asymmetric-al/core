# Asymmetric.al Core — OpenSpec Index

Injected planning context lives in `openspec/config.yaml`. This file is the
human-oriented index. It does not prove that proposed work has shipped.

## Current vs intended

- **Intended behavior:** explicit human decision and the latest ratified
  domain-owner amendment for the exact scope, reconciled with durable OpenSpec,
  the approved active change, accepted ADRs and owner PRDs. Follow explicit
  supersession; directory location or a newer timestamp cannot settle a conflict.
- **Source ownership:** [Document authority](../docs/ai/document-authority.md)
  identifies canonical authoring sources, generated views, current phase
  packages and status boundaries. A generated OpenSpec projection is maintained
  through its declared source, not as a competing product decision.
- **Current reality:** code and migrations, tests and CI, runtime evidence,
  then documentation.
- An active change governs what a branch is trying to change. It does not
  prove the behavior shipped.

## Spec taxonomy

**Platform intent** (`openspec/specs/platform-*/spec.md`):

| Spec              | Path                                             |
| ----------------- | ------------------------------------------------ |
| Product intent    | `openspec/specs/platform-product-intent/spec.md` |
| Surfaces          | `openspec/specs/platform-surfaces/spec.md`       |
| Principles        | `openspec/specs/platform-principles/spec.md`     |
| System boundaries | `openspec/specs/platform-boundaries/spec.md`     |

**Capability specs:** `donation-lifecycle`, `contribution-operations`,
`crm-core`, `identity-and-access`, `workflow-orchestration`,
`agent-instruction-system`, `openspec-contract-maintenance`,
`shared-ui-primitives`, `ui-class-merging`, `eve-autonomous-operations` and
the other `eve-*` specs.
`bun run openspec -- list --specs` prints the current set.

Read every unconditionally referenced `openspec/contracts/` section in full.
The complete clauses, concise requirement, and original scenarios form one
contract. These repository-root references survive sync and archive moves;
their proposed, accepted, or historical status follows the referencing
requirement. See [binding contract sections](contracts/README.md).

Architecture trees and route tables stay in
`docs/guides/architecture/overview.md`.

## Decision guide

Read the relevant additions below alongside their durable owners. The founder
ratified these twelve decisions on 29 December 2026. The change is active.
Approval sets direction and grants no new execution permissions.

- [Platform principles](changes/adopt-core-decision-principles/specs/platform-principles/spec.md)
  cover defaults, customer requests, complete delivery, reuse, future work,
  attention and relationships. Keep the [existing priority ladder](specs/platform-principles/spec.md).
- [Product intent](changes/adopt-core-decision-principles/specs/platform-product-intent/spec.md)
  covers when AI should prepare work and how to evaluate the whole task.
  Apply the domain rules and [authority boundaries](specs/platform-boundaries/spec.md).
- [Agent instructions](changes/adopt-core-decision-principles/specs/agent-instruction-system/spec.md)
  cover urgent repairs, automatic independent fixes and the separate offer
  for improvements that survive a challenge. Respect explicit task limits.

For fixes and features, use the [roadmap](../docs/prds/sitestacker-parity/roadmap.md)
to locate the owning spec, dependencies and later uses. For a material choice,
explain the trade-off in the existing proposal or design. Make the expected
outcome observable in a scenario and check it during verification. A fix that
restores agreed behavior can use the existing contract and a regression test.

## Monorepo boundaries

- `apps/admin` — Mission Control (port 3030)
- `apps/donor` — donor portal and public tenant website (port 3000)
- `apps/missionary` — missionary app (port 4000)
- `packages/api` — canonical business and data-access boundary
- `packages/auth`, `packages/database`, `packages/env`, `packages/ui`
- Asym Postgres owns application and CRM truth. Twenty CRM is retired.

## Instruction ownership

- `AGENTS.md` is the always-on coding-agent router.
- Canonical skills live under `docs/ai/skills/`.
- `.agents/skills/`, `.cursor/skills/`, and `.claude/skills/` are runtime
  mirrors (`bun run skills:sync` / `bun run skills:verify`). `.agents/skills/`
  also holds ecosystem-origin skills that have no canonical copy; the other two
  mirror those as well.
- TDD is required for substantive behavior. UI preserves exact `base-maia`.

## OpenSpec workflow

Use the repository-pinned local CLI only:

```bash
bun run openspec -- list
bun run openspec -- show <item>
bun run openspec -- validate --all --strict
bun run openspec -- validate --archived
```

Router and selected workflows: `openspec` (general OpenSpec entry point and
read-only status) plus Explore, Propose, Update, Apply, Verify, Sync, Archive.
Skills start at `docs/ai/skills/openspec/SKILL.md` and
`docs/ai/skills/openspec-explore/SKILL.md`. Numbered commands
`/1-start-project` through `/4-close-project` wrap those workflows.

Do not enable New, Continue, Fast-forward, Bulk archive, Onboard, Stores, or a
custom schema.
Do not run `openspec update` against this customized repository.
Do not archive until implementation is accepted repository reality.

## Authoritative links

- CRM truth: `docs/adr/0001-asym-postgres-owns-crm-truth-twenty-retired.md`
- OpenSpec rulebook: `docs/ai/rules/openspec.md`
- Data access: `docs/guides/architecture/data-access-boundary.md`
- Instruction system: `openspec/specs/agent-instruction-system/spec.md`

## Validation

The Phase 29 `files-documents` active change is generated from
`docs/prds/sitestacker-parity/phase-29-files-documents.md` and its six canonical
volumes. Use `bun run verify:phase29-spec` to verify source preservation, exact
trace and generated full contracts. Publication does not establish runtime
qualification and the change remains active until implementation is accepted.

- `bun run openspec:validate`
- `bun run openspec:audit-archive`
- `bun run verify:openspec-deltas`
- `bun run skills:verify`
- `bun run check`
- `bun run ci:preflight`
- `bun run lint`
- `bun run typecheck`
- `bun run test:unit`
- `bun run format:check`
- `bun run verify:workspace-contract`

Scoped app commands:

- `bun run dev:admin`
- `bun run dev:donor`
- `bun run dev:missionary`
- `bunx turbo run lint --filter=@asym/admin`
- `bunx turbo run lint --filter=@asym/donor`
- `bunx turbo run lint --filter=@asym/missionary-app`
- `bunx turbo run typecheck --filter=@asym/admin`
- `bunx turbo run typecheck --filter=@asym/donor`
- `bunx turbo run typecheck --filter=@asym/missionary-app`

## Operating Constraints

- Preserve the small Next.js-managed opening block in `AGENTS.md`; keep the
  committed `.next-docs/` fallback searchable without embedding its compressed
  file index in the always-on root instructions.
- Preserve nested `AGENTS.md` files under `supabase/` and `scripts/`.
- Keep instruction diffs surgical and avoid touching product code, tests,
  database files, or unrelated infra when working on the instruction system.
- When a change affects durable workflow or intended behavior, update OpenSpec
  alongside the checked-in instruction files.
