# Applying the founder's decisions in Core

## Context

The founder ratified the twelve decisions on 29 December 2026. Numbers below trace the interview. They carry no priority. The existing platform ladder resolves conflicts and domain owners still set the rules for each action. The examples illustrate decisions, without asserting that a feature is live.

## Goals / Non-Goals

Put each decision with the contract it clarifies and let agents find it at the point of choice. Preserve accepted ADRs, phase dependencies and explicit-only workflows. This change affects instructions and planning only. It changes no product app, package, API, job, store, permission, provider or data owner. A coding agent repairing a bug and product AI acting for a ministry have separate authority.

## Decisions

Use three additions to existing capabilities. A separate principles manual would split ownership. Amending the source roadmap would turn examples into phase commitments.

| Interview | Owner in this change                                                       | Precedent or boundary                                                                                                                                                                                                                                                                                               |
| --------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1, 2, 3   | [Defaults, ministry needs and delivery](specs/platform-principles/spec.md) | ADR-0036 and ADR-0053 distinguish facts from choices. Phase 33 (Reporting & BI / Report Studio) plans standard reports before the builder.                                                                                                                                                                          |
| 4, 7, 8   | [Defects and improvements](specs/agent-instruction-system/spec.md)         | Authorized Work Continues to the Requested Boundary still applies. Severity determines interruption. Existing release blockers, issue labels, tool limits and role restrictions remain independent.                                                                                                                 |
| 5, 6      | [Reuse and future requirements](specs/platform-principles/spec.md)         | ADR-0244 separates delivery from policy. Phase 30 (Imports & Migration Tools) ADR-IM-011 retains import processing. ADR-0208 and ADR-0210 preserve facts and identifiers for later consumers.                                                                                                                       |
| 9, 10     | [Attention and relationships](specs/platform-principles/spec.md)           | ADR-0027 governs notices. Phase 27 (Donor Development & Portfolio Management) D27–D28 and Phase 28 (Missionary Workspace Depth & Support-Raising CRM) D40 distinguish evidence from speculation.                                                                                                                    |
| 11, 12    | [Assistance and evaluation](specs/platform-product-intent/spec.md)         | Apply AI Assistance Is A Core Product Direction, its full contract and ADR-0240 as amended. Contrast Phase 21 (Missionary Field Accounts & Support Balances) extraction with author-requested writing. Keep the evaluation and release gates of Phase 40 (Data Stewardship, Global Search & AI Operator Workbench). |

Route the CLI, delivery guidance, agent entrypoint and decision skills through the Decision guide in `openspec/project.md`. A short pointer avoids injecting twelve requirements into every task. Use existing proposal, design, scenario and verification sections for consequential choices. No new template, phase gate, score or compulsory skill sequence.

## Risks / Trade-offs

- An attractive suggestion could be mistaken for a defect. Require a reproducible failure of agreed behavior. Preserve independent review of unrelated changes and explicit read-only boundaries.
- A phase example could be mistaken for execution authority. Check the current owner, permission and qualification evidence. For AI compare the full task with its realistic alternative, including human correction. No universal threshold was chosen.
- A discovered rule can still be misapplied. Compare fresh responses before and after routing and exercise negative cases alongside structural and mirror checks.

## Migration Plan

Use the ratified additions alongside the durable contracts while this change is active. After merge and whole-change verification, sync through Core's normal workflow and retarget the Decision guide to the durable owners before archive. Follow the proposal's rollback path for routing problems. No data migration or runtime rollout is involved.
