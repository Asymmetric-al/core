# Phase 42 — Web Studio hybrid authoring

**Scope since 2026-11-30:** visual editing (`WEB-VISUAL`) and Unified Tenant Brand Theming, by [ADR-0243](../../adr/0243-declarative-web-studio-and-unified-tenant-brand-theming.md). WEB-SOURCE and WEB-HYBRID are retired. Text in this package about ministry-owned source, isolated builds, a separate composer origin or a custom redesign is planning history and orders no work.

Planning contract reconciled on 2026-09-22 under AL-1892 from the user-supplied complete program roadmap. This is implementation planning, not evidence that the application, a dependency cohort, provider, source connection or deployment is qualified.

## Authority and authoring

The [supplied roadmap](../program-roadmap/source-2026-09-22/supplied-roadmap.md), [integration guide](../program-roadmap/integration-guide.md) and preserved original assets establish source provenance. This package is the operative reconciled authoring source. Its explicit Phase 23/24 successor scope is recorded in [adoption](adoption-map.md), [decisions](decisions.md) and [owner contracts](owner-contracts.md). Historical research and source validation remain dated evidence; latest vendor documentation or a file’s newer date does not replace accepted owner intent.

The planning capture of 2026-09-22 holds **48 HW requirements, 96 paired scenarios, 14 additional HA-INT integration cases, 27 HA packages, 18 WF journeys, 12 native AU behaviors and Q01–Q09**, and keeps every ID. Still in scope are HA-1.1 to HA-3.6, HA-5.1, HA-5.3 to HA-5.5 and HA-6.1 to HA-6.4, each in its WEB-VISUAL part only; HA-4.1 to HA-4.5 and HA-5.2 are dropped, and HA-3.3 and HA-6.3 are narrowed in the [implementation graph](implementation-plan.md). Canonical requirements, tasks, workflows, automations and checkpoints live in `contracts/`; traceability and the declared Markdown/OpenSpec views are synchronized projections, not independent authoring authorities. Run `node docs/prds/web-studio-hybrid/tools/render-package.mjs --write` for the six declared traceability/document views. `tools/verify-package.mjs` checks correspondence without mutation.

## Read in order

1. [Proposal](proposal.md), [decisions](decisions.md), [owner contracts](owner-contracts.md) and [adoption map](adoption-map.md).
2. [Product workflows](workflows.md), [design](design.md), [visual grammar](ux-and-composition.md), [data/API contracts](data-and-api-contracts.md), [state machines](state-machines-and-protocols.md).
3. [SDK and source delivery](presentation-sdk-and-source.md), [preview/release](preview-and-release.md), [native automation](automations.md), [security](security.md).
4. [Full requirements](requirements.md), [all paired scenarios](acceptance-scenarios.md), [integration cases](integration-scenarios.md), [qualification](acceptance-and-qualification.md), [implementation graph](implementation-plan.md).
5. [Adversarial findings](adversarial-findings.md), [dated evidence](evidence.md), [structural references](reference-contracts.md), [reference checks](reference-checks.md), [original validation report](source-validation-report.md).

## Release checkpoints

WEB-VISUAL is the current checkpoint. The other two rows are retired and kept as the record of the 2026-09-22 plan.

| Checkpoint           | Required proof                                                                                                                                                                     | Excluded prerequisite                                                  |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| WEB-VISUAL           | Complete real standard-renderer authoring, layouts, media/reuse/locale, acknowledged save, exact preview, publish/schedule, recovery, migration, accessibility and staff usability | Git credentials, custom source/build service, optional Workflow Studio |
| WEB-SOURCE (retired) | Conventional fresh-clone development, public SDK, verified capture, isolated build, independent D9 admission, controlled runtime availability, replacement and recovery            | Site activation or a hosted IDE/model account                          |
| WEB-HYBRID (retired) | Actual custom redesign through D10 followed by independent staff editing/release/recovery, complete locales and preserved content                                                  | Any inference that source deployment or a green build published a Site |

The native CMS remains usable when Phase 42 is disabled. The AU behaviors remain native Web behavior when optional Workflow enrollment is disabled, except AU03, AU04 and AU10, which served the retired source checkpoints and order no work. Phase 42 does not depend on Phases 34, 39, 40, 41, 43 or 44; exact source capability gates still apply to their consuming paths. The phase is complete after the WEB-VISUAL exit, Unified Tenant Brand Theming and every applicable requirement/scenario proof pass.

## Verification

Run `node docs/prds/web-studio-hybrid/tools/verify-package.mjs`, the repository-pinned strict OpenSpec validation and delta compatibility gate. These prove planning integrity only. All real C/D/B/O/U qualification evidence remains required. The original Python examples are research fixtures and must never be deployed as Core authorization or data adapters.
