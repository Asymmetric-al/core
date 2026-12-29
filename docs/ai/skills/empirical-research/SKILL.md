---
name: empirical-research
description: "Decide whether a proposed feature, dependency, architecture change or optimization warrants investment when a disputed assumption could change the choice. Compare alternatives with a small falsifiable check. Skip settled tasks and simple factual lookups."
---

# What evidence would change the decision?

## Workflow

1. Identify the user, problem, outcome and disputed claim. Follow `openspec/project.md#decision-guide` and `docs/ai/document-authority.md` through the roadmap, principles, goals, boundaries, full referenced clauses and owner decisions. Separate proposals from accepted intent. If a binding rule settles it, cite it, offer a compliant alternative and stop.
2. Trace the current path through source, installed versions, tests and available observations. For dependencies, check qualification records and acceptance tests for restrictions before proposing a trial. Use Core's `research` skill for unresolved external or domain facts. Check applicable primary sources against the installed version. Compare keeping today's behavior, removing or simplifying work, and the proposal on the same outcome, risks, maintenance cost and reversibility.
3. Before testing, predict a result that would reverse your preference. Pick the cheapest discriminating check. A source trace may settle a small question. For higher stakes, test failure cases and seek independent evidence. Use an existing TanStack oracle for the accepted behavior it covers, never to promote a hypothesis into a law.
4. Run the check within authorization. Use safe fixtures, tests, observations or an isolated experiment. For speed claims, compare identical workloads and outputs, record environment and commands, repeat and report spread, errors and end-to-end effects. Isolate the suspected bottleneck before attributing a gain to it. Respect explicit-only gates for prototype, benchmark and p3 skills.
5. Stop when more evidence would not change the choice. Compare reuse, extension, libraries, services and custom work where viable on lifetime cost and control. If blocked, identify the unrun check. Keep weak findings provisional. For an improvement discovered during authorized implementation, test the strongest objection and follow the guide's separate offer and issue rules only if the benefit holds up.

## Checklist

- Recommend a choice with trade-offs, confidence, residual uncertainty and reversal condition. Separate measured results, verified facts with sources, assumptions and judgment. Include enough detail to reproduce material observations.
- If only an owner preference can decide, explain the options and recommendation, then ask one question at a time. Research grants no implementation, external action or policy approval.
