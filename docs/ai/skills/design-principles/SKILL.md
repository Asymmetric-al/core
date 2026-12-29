---
name: design-principles
description: "Resolve competing priorities or refine durable Core decision rules across product, engineering, architecture and operations. Use for recurring trade-offs, conflicting principles or a proposed shortcut that may compromise an invariant. Skip routine implementation and styling."
---

# Which choice should prevail?

## Workflow

1. Name the decision, affected people, viable choices and what each sacrifices. For a broad review, start with repeated disagreements in issues, incidents, ADRs or reviews. Trace two examples to the decisions and harms behind them. A repeated workaround alone proves no preference.
2. Follow `docs/ai/document-authority.md`. Read the priority ladder in `openspec/specs/platform-principles/spec.md`, relevant platform boundaries and owner requirements, including complete linked contract sections and scenarios. Check the owner PRD, accepted ADR or ruling, supersession and matching active change. Separate accepted intent from proposed changes and observed behavior.
3. Rule out options that breach binding constraints. Apply the ladder to the remaining conflict. Name the deciding clause, why the losing value still matters and how to preserve it. For example, narrow a giving release to one verified path if that saves time without sacrificing reconciliation. Never ask whether to waive a settled protection.
4. Look for a contradiction, uncovered case or redundant rule. Test a candidate on a second case and a counterexample where the other choice should win. Would it survive replacing the library or ending the deadline? Keep local tactics scoped and temporary. If an existing clause suffices, cite it and stop.
5. For a genuine gap, propose wording of the form “When … prefer … over … because … unless …”. Identify its scope, priority relative to existing rules and exact owner document or OpenSpec change. Preserve last agreed behavior while unresolved. A proposal never changes policy.

## Checklist

- Give the decision, cited rationale, cost and boundary where it changes. Label inference separately.
- Only for a material unresolved value choice, recommend an option, explain the trade-off and ask one question at a time. No interview by default.
