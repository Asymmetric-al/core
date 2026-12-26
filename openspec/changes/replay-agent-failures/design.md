# Design

## Context

The same incident can appear in a parent, child and retry. Historical conversations can contain credentials and unrelated private work. A model can describe a successful operation without doing it.

## Goals / Non-Goals

Measure observable behavior against sanitized recurring incidents. Keep local editing and offline grading inexpensive. Exclude service mutations, repository writes by trial agents, private transcripts and alternate inference providers.

## Decisions

- Count independent conversations where possible and record scope and exclusions. Maintain a small case library with the failure signature and success criteria outside the agent's context.
- Materialize a fresh project per attempt. Exercise Codex instruction discovery, project configuration and local tools. Restrict operations to fixtures, hold grading constant, and report the changes between configurations.
- Require a subscription login and an available account before a live trial. Check the recorded execution identity. Distinguish unavailable or incomplete runs from model failures.
- Grade actions separately from the final answer. Record first mistakes even when an agent recovers. Keep controls and rerun cases with different inputs.

## Risks / Trade-offs

The local tool contracts can reproduce decision errors without reproducing a service outage or full production checkout. Small samples and changes to the model limit generalization. Record these limits with the results. Discard temporary sessions and credentials after each run.

## Rollback

Remove the opt-in runner and revert the guidance and project reasoning default. Personal settings, remote services and product data require no restoration.

## Adoption

Default the runner to `brief-tools` while keeping live execution opt-in and previous profiles selectable. Use medium reasoning effort for ordinary Codex project work without replacing base instructions or the settings of named roles. Keep the portable advice about workspace boundaries, independent work and evidence reuse in the root instructions. Only the disposable project gets simulated tools and restrictions on shell access.

## Follow-up experiments

Keep the first 39 cases stable. Use a separate set of new challenges for diagnosis and keep another set out of tuning. Compare one layer at a time where possible. Report task completion separately from error-free execution, with the CLI's token usage and fixture tool counts as secondary measurements. Only matched, verified attempts contribute to the comparison. Check changed advice against a reversed condition before recommending it.

Two experiments use real project tools. The guide finder matches filenames within one app before considering committed fallback guides. The CLI lists files in the checkout. The optional replay tool passes synthetic paths to the same matcher and returns paths without their contents. A read is still required for credit.

The repair probe supplies one synthetic file to the scoped fixer in a temporary Git project. Fresh format and lint checks examine the resulting bytes. The original command could return success before a formatter introduced new spacing findings. Run the second audited lint pass after formatting and check the final format. Keep this bounded and use read-only verification if the first pass creates a partially staged file. The extra checks add local work. They preserve the existing list of allowed repairs.
