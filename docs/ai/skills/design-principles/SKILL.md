---
name: design-principles
description: "Resolve competing priorities or refine durable Core decision rules across product, engineering, architecture and operations. Use for recurring trade-offs, conflicting principles or a proposed shortcut that may compromise an invariant. Skip routine implementation and styling."
---

# Which choice should prevail?

## Workflow

1. Name the decision, affected people, viable choices and what each sacrifices. For a broad review, start with repeated disagreements in issues, incidents, ADRs or reviews. Trace two examples to the decisions and harms behind them. A repeated workaround alone proves no preference.
2. Follow `docs/ai/document-authority.md` and `openspec/project.md#decision-guide`. Read the relevant rulings alongside the priority ladder in `openspec/specs/platform-principles/spec.md`, platform boundaries and owner requirements, including full linked clauses and scenarios. Check the whole roadmap for dependencies and later uses, then the owner PRD, ADRs, supersession and active change. Separate accepted intent from proposals and observed behavior.
3. Exclude options that breach binding constraints. Apply the ladder. Name the deciding clause, why the losing value matters and how to preserve it. A complete independently planned capability can ship first. Never silently drop required scope or ask to waive reconciliation. For a discovery during implementation, distinguish a defect to fix now from an improvement to challenge using the guide's agent instructions.
4. Look for a contradiction, uncovered case or redundant rule. Test a candidate on a second case and a counterexample where the other choice should win. Would it survive replacing the library or ending the deadline? Keep local tactics scoped and temporary. If an existing clause suffices, cite it and stop.
5. For a genuine gap, propose wording of the form “When … prefer … over … because … unless …”. Identify its scope, priority relative to existing rules and exact owner document or OpenSpec change. Preserve last agreed behavior while unresolved. A proposal never changes policy.

## Checklist

- Give the decision, cited rationale, cost and boundary where it changes. Label inference separately.
- Only for a material unresolved value choice, recommend an option, explain the trade-off and ask one question at a time. No interview by default.
