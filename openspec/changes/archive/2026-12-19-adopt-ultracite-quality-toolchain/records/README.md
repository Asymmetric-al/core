# Delegate records of the quality-toolchain migration (AL-2728)

These are the briefs, reports and one patch from the delegates who built the migration's tasks under a coordinator.
They were copied here on 1 December 2026 from the coordinator's private working folder, so that an agent on any
machine or harness can resume the work. Before this they existed only on the coordinator's machine.

They are records, not instructions. `design.md` is the plan, `tasks.md` the checklist and `final-handoff.md` the
final state; `pause-handoff.md` is kept as history. A record may be out of date in two ways. Its facts describe the
tree it was written against. Its plan references may point to plan v10, which v11 simplified. Where a record and the
repository disagree, the repository is right.

## How they were copied

- **Files:** copied byte for byte, then formatted. The only content change replaces the coordinator's local
  scratchpad path with `<coordinator-scratchpad>`. In the briefs, `SCRATCH` means that folder:
  - `SCRATCH\council\a1\reports\X` is `records/reports/X` here;
  - `SCRATCH\council\a1\patches\lc-0.patch` is `records/patches/lc-0.patch`;
  - the other patches are not copied.
- **Left out:**
  - the owner's assignment and research handoff, which are not published (see the header of `design.md`);
  - the council's raw round transcripts, which `council-record.md` summarizes;
  - plan drafts (the git history of `design.md` keeps v10 and v11);
  - machine-specific scripts;
  - the patches of tasks that have merged. Their content is in the commits that `pause-handoff.md` section 2 lists.

## Index

<!-- prettier-ignore -->
| Task | Brief | Report | State, and what a resuming agent needs from it |
|---|---|---|---|
| All | `briefs/common.md` | | The rules every implementation delegate followed: what a delegate may write, test-first, the coordinator's edits. A template once updated: add the comment ban and `bun run verify:comments`; drop the deleted Shadscan and React Doctor ledgers; use the Oxfmt check after FC-1; for repair tasks, allow the product paths the brief names; ignore its base commit and its "A1" references |
| TC-2 | `briefs/tc-2.md` | `reports/tc-2.md`, `reports/tc-2-upstream-report.md` | Merged in #2730. The Ultracite anti-slop patch (`tooling/quality/patches/ultracite@8.3.0.patch`) and the draft upstream issue. No upstream fix exists as of 1 December 2026, so the patch is permanent for now: re-key it on an Ultracite bump (`pause-handoff.md` section 5.7) |
| TC-3, TC-4 | `briefs/tc-3-4-lean.md` | `reports/tc-3-4.md` | Merged in #2730. The lint launcher, first root config and the TSRS identity proof. `briefs/tc-3-4.md` is the earlier, fuller brief that v11 replaced |
| CR-2730 | `briefs/cr-2730.md` | `reports/cr-2730.md` | Merged in #2730. Review fixes |
| TS-1, GEN-1a, RB-1 | `briefs/ts-1.md` | `reports/ts-1.md` | Merged in #2731. The compiler move to TypeScript 7.1.0-beta and the rehearsed rollback |
| TS-3 | `briefs/ts-3.md` | `reports/ts-3.md` | Merged in #2731. Programs for root config, `scripts/` and `tooling/`, and the lint-context programs for the central tests |
| FM-1, FM-2, FM-3, GEN-1b | `briefs/fm.md` | `reports/fm.md` | Merged in #2731. The Oxfmt config, the one formatting adapter and its callers. FC-1 builds on it. `briefs/fm-1.md` is the earlier v10 brief |
| SD-1 | `briefs/sd-1.md` | `reports/sd-1.md` | Merged in #2731. The report lists every function changed in `scripts/verify/shadcn-diff.mjs`; use it if a later edit to that file conflicts |
| PL-0 | `briefs/pl-0.md` | `reports/pl-0.md` | Merged in #2731. The ESLint parity list and its seeded violations. LC-1 item 9 retires the generator |
| PL-1 | `briefs/pl-1.md` | `reports/pl-1.md` | Merged in #2731. The per-rule policy, the pending list and its verifier. Its `verify:lint-pending` script entry still applies. **Its `ci:preflight` and CI edits predate #2726 and are superseded** by `pause-handoff.md` section 7, LC-1 items 2 and 3 |
| PL-2 | `briefs/pl-2.md` | `reports/pl-2.md` | Merged in #2731. Framework scoping, the Playwright scope and the import tiers. The report notes the public-content boundary check that still runs through ESLint (LC-1 item 8) |
| QB-1 | `briefs/qb-1.md` | `reports/qb-1.md` | Merged in #2731. The TanStack Query bridge and its controls |
| LC-0 | `briefs/lc-0.md`, `briefs/lc-0-review.md` | `reports/lc-0.md`, `reports/lc-0-review.md` | **Half done.** `patches/lc-0.patch` holds all 17 repairs as the author wrote them. The eight the review accepted merged in #2738. **Do not apply the other nine hunks as they are**: the review rejected them. `pause-handoff.md` section 4.2 and the review say what each needs |
| AP-1, SR-1, TC-6, TID-1, VM-1, VQ-1 | `briefs/ap-1.md`, `briefs/sr-1.md`, `briefs/tc-6.md`, `briefs/tid-1.md`, `briefs/vm-1.md`, `briefs/vq-1.md` | `reports/sr-1.md` | **Superseded.** Tasks of plan v10 that v11 dropped (`design.md` section 11). Kept for the record only |
