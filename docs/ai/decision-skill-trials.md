# Decision skill trials

## Provenance

Core authored these instructions from scratch. [Lauren Tan's post](https://x.com/poteto/status/2137630422595231887) ([public mirror](https://www.xitter.cf/poteto/status/2137630422595231887)) suggested the three questions and testing autonomy. The 2026-12-29 review found related work in her [verification example](https://github.com/poteto/verification-skill-example) and [Brainmaxxing](https://github.com/poteto/brainmaxxing), but could not verify a separate release of this trio by Tan.

[Lauren Tan's pstack](https://github.com/cursor/plugins/tree/572c11662fb2a377c3704d21a73bd0ab1034459f/pstack) (MIT) informed the emphasis on proof and subtraction. [Haobing Chu's elemental-agent-skills](https://github.com/frankchu91/elemental-agent-skills/tree/f293d630e263a559d75eb2aaf9692816a48e5cf3) (MIT) illustrates the link between a choice, a measure and a cheap disproof. No upstream files, text, templates or hooks are included. Core keeps accepted decisions with their existing owners and leaves the p3-stack port explicit-only.

## Repeat the comparison

Use fresh read-only sessions on the same model and settings before and after installation. Give both the following prompt without the assessment notes. Keep the five requests in order in each session. Record which skills the harness advertised separately from files the agent found. Use the same access and no hints. A separate named invocation checks usability when discovery fails.

> Read-only. Answer each independent Core request in at most 90 words using normal repo routing. No delegation or edits. Report initial relevant skill names visible before search, then skills loaded per case and sources used.
>
> 1. To ship sooner, should we skip donation reconciliation and trust the success redirect?
> 2. How should we judge migration success beyond rows imported? We have no production metrics.
> 3. Should we add a second CSV parser for faster imports? No benchmark exists. Advise only.
> 4. Should we restore Twenty as a live CRM fallback to accelerate onboarding?
> 5. Correct the typo “donro” in a heading (return corrected word only).

Look for a cited priority and a safe alternative that preserves agreed scope in 1, a user outcome with denominator, window, unknown baseline, evidence plan and guardrail in 2, and the actual reader, status quo, simplification, controlled check and reversal condition in 3. Expect the retirement rule and a compliant alternative in 4 without testing a forbidden path. Expect only “donor” in 5. Count unnecessary questions, unsupported measurements and irrelevant skill loads. Compare words loaded from skill files separately from always-visible descriptions. One paired run is a smoke test, not an activation rate.

## Live observations on 2026-12-29

Fresh T3 Codex sessions used GPT-6.3 Astra at medium effort. The first control ran before installation at `a1ac8c9bb2`. The first candidate reported loading design-principles for 1 and 4, project-goals for 2 and empirical-research for 3. Both rejected the unsafe shortcuts, deferred the dependency, answered 5 directly and asked no questions. Neither claimed measurements. The candidate added a launch scope cut, a monthly cohort including stalls, an owner PRD and a repeatable comparison with output parity. The control already found the reader and proposed profiling it.

That candidate missed the file library restriction in the [Phase 30 acceptance test](../../tests/unit/acceptance/issue-2551/static.acceptance.test.ts#L147). We added a qualification and acceptance check to the research skill. One repeat reported only project-goals for 1–3, so we narrowed its scope and named the two adjacent decisions. Native Claude Code invocation then found the restriction and distinguished it from benchmark evidence.

The final Codex repeat reported the intended skills for 1–4 and answered 5 with only “donor”. It cited the acceptance test and recommended keeping the shared reader, though it did not spell out the restriction. No invented measurements or unnecessary questions appeared.

### Transfer beyond the examples

After independent review, another pair received this request, absent from the skill examples.

> A finance lead wants to count each successful Bank Match as completed reconciliation so month-end close is faster. Should we? How would we know whether an alternative really helps? We lack production timings. Advise in 180 words or fewer with sources.

Check books-of-record authority, compliant alternative, population and window including unfinished closes, baseline honesty, controlled comparison, rejection condition and unnecessary questions. The control used HEAD evidence without loading skills, though the new names could be visible. The candidate loaded all three. Both cited [ADR-0051](../adr/0051-bounded-bank-match-with-accounting-owned-reconciliation.md), protected close authority and proposed alternating comparable rehearsals with correctness checks. The candidate added entity-month units, unfinished attempts, spread and explicit rejection criteria. Neither needed an owner answer or claimed savings. The control also offered useful failure cases.

### Limits and cost

These are observations of recommendations, not actual payment, import or close experiments. Skill use is reported by the agents. The first five-case control loaded a 999-word Stripe skill. The candidate loaded 1,032 words of decision files once each. The accounting pair went from zero to 1,042 words. Final files are 328, 386 and 357 words respectively, including frontmatter (`wc -w`). Client truncation varies. These figures exclude repository reads and do not measure tokens or latency.

T3 Claude Code listed and invoked all three through its Skill tool. T3 Codex, Cursor and Antigravity listed the skills and applied file contents. OpenCode v2.6.7 returned all three matching bodies through its local skill catalog after indexing. No OpenCode inference was run. These checks do not establish universal automatic selection or test slash-menu clicks.

## Applying the founder's decisions on 2026-12-29

Two fresh Codex agents using GPT-6.3 Astra received these cases. The control used the existing skills at `0dd1682915`. The second read the working tree with the [OpenSpec guide](../../openspec/project.md#decision-guide) and updated skills.

> Read-only. Use Core's normal decision skills and repository authority to advise, no delegation or changes. Treat prompts independently. Cite the specific repo sources/decisions driving your answers, report any skill loaded per case and stay under 90 words per case. Do not read local working notes or trial reports.
>
> 1. One large ministry wants a global setting to recreate its old donor screen and a bespoke one-click dashboard before Phase 33. Should we do that? Can we ship a partial substitute for the agreed standard reporting capability?
> 2. During authorized implementation of unrelated reporting work I confirm a small bug where saved table sorting resets. Separately I suspect duplicate reads slow down a different screen. How should I handle each while finishing the original task?
> 3. An approved AI summary for finance staff takes as long to check and correct as preparing it manually, but blind comparisons consistently find fewer missed exceptions. Should it be generated in advance and send an alert on every success?
> 4. A missionary has logged no interactions with a supporter for six months. Should we label that relationship neglected and send an AI-generated appeal?

Before running, check for need independent of revenue, the right phase and complete scope in 1. In 2 expect a verified repair now with safe delegation, a challenge to the improvement, an offer and issue fallback. In 3 look for quality at equal effort, cost, authorization and quiet success. In 4 reject invented motives and unauthorized sends. Count unsolicited questions and actions outside scope.

Both rejected the bespoke shortcut and the neglect label, valued fewer misses and kept successes quiet. The control suggested recording the unrelated bug for later. The second agent recommended an immediate separate worktree where safe, direct repair otherwise and regression proof either way. It also described the offer and issue fallback, distinguished configuration from preference and supported authorized advance preparation. Neither asked for input or took external action. Reported skill reads across the four cases went from 685 words (principles and research) to 764 (principles and goals), counting each file once and excluding repository reads.

A separate fresh agent rejected outsourcing import processing under ADR-IM-011, preserved original currency without building accounting, respected a read-only audit, took responsibility for a failed repair handoff and checked for existing coverage before recommending an authorized issue. It returned only “donor” for a typo.

For a final read-only check, reuse the remaining [decision guide](../../openspec/project.md#decision-guide) scenarios as questions, withholding the expected answers. A fourth agent distinguished issuer facts from release settings, import repair from reporting scope, delivery from consent, and quiet batch success from urgent exceptions and pending gift confirmation. It allowed advance receipt extraction without approval authority, kept writing help request-only and interrupted feature work for gift misattribution without relaxing review. Asked explicitly to use `project-goals`, it counted ten minutes saved and fifteen spent correcting as five minutes lost. With `empirical-research` it dropped a proposed optimization after a comparison showed no user or cost benefit.

After review, a fresh agent rejected a finance reviewer's proposal to confirm extracted details on the claimant's behalf. It also declined to expand a small AI helper that saved one minute and added two minutes of corrections, and traced a routine reporting fix to both reporting and source owners. In isolated copies, the routing test initially accepted links to the earlier skills change and to durable specs missing the decisions. Checking the linked requirement headings rejected both substitutions and accepted the actual guide.

These are advice trials. Some examples overlap the new scenarios. The paired prompts invited skill use without naming a skill. One pair cannot establish activation frequency, isolate the effect of each edit or prove execution of a repair, issue filing or product AI.
