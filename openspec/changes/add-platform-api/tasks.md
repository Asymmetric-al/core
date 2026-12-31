# Tasks

These are OpenSpec plan items for the `platform-api` capability, mapped to the published tickets `#4230`–`#4324` under parent specification [AL-4227](https://github.com/Asymmetric-al/core/issues/4227). Every behavioral task uses red-green-refactor at the two confirmed testing places (at Asym's doors and on Mission Control pages). Do not mark a task complete without fresh evidence.

## 0. Plan integration, text corrections, and shared foundations (Step 0)

- [ ] 0.1 Land the Phase 31 specification (main page, 12 parts, 4 annexes), the 658-story ownership and join-points map, this `add-platform-api` OpenSpec change, Phase 1 ownership matrix rows and unified outside-record link contract (founder-confirmed 2026-12-31 on `#4230` / PR `#4328`), roadmap/phase-map/`phases.json` updates, Phase 33 monthly giving definition, and `decisions-and-gates.md`/`owner-constraints.md` updates (`#4230`).
- [ ] 0.2 Land coordinated text corrections for the first assistants across accepted ADRs, OpenSpec contracts, roadmap, and guides (`#4231`, founder-confirmed in PR).
- [ ] 0.3 Extend the single typed action registry (`packages/api/src/command-registry/`) with five default-closed eligibility flags, risk tiers, human-only classification, explicit field allowlists, provenance markers, and JSON Schema 2020-12 metadata (`#4232`), and add the two new field-policy surfaces (`outside AI app`, `ministry's own AI`, default-closed) (`#4233`).
- [ ] 0.4 Complete founder/legal preparation items before real ministry data, including support terms, external revocation-journal location, and small-group / legal checklists (`#4234`).

## 1. Monthly giving page (Step 1)

- [ ] 1.1 TDD the shared monthly giving calculation (gift date fixed by the books in Legal Entity time zone, money received after refunds, fund amount excluding giver-covered fees, per-currency separation, multi-entity stop) (`#4235`).
- [ ] 1.2 TDD administrator draft/preview/publish setup with approved fund board labels, name-check guardrails, and `"Asym's AI may see this label"` opt-in (`#4236`).
- [ ] 1.3 TDD silent small-group exclusion (`< 5` givers, `>= 50%` single-giver share, `< 5` missionaries on support) and protected/unreviewed worker removal before aggregation (`#4237`).
- [ ] 1.4 TDD optional combined missionary support line (`Off`, `Staff only`, `Staff and assistants`) (`#4238`) and non-AI plain summary + ready questions (`#4239`).
- [ ] 1.5 Complete founder threshold confirmation and open the monthly giving page with real figures (`#4240`).

## 2. Operations register, checks, alarms, and help requests

- [ ] 2.1 TDD the unified `"Integrations & Agent Access"` register page in Mission Control with distinct state vocabulary and WCAG 2.2 AA / keyboard / 320px browser proofs (`#4241`).
- [ ] 2.2 TDD scheduled connection health checks, overdue deadlines, and out-of-band operator alarms (`#4242`).
- [ ] 2.3 TDD `"Get help"` capture with safe connection state (`#4243`) and the in-Asym help-request store with deterministic fixed-rule routing (`#4244`).

## 3. Staff assistants, verified home domain, and Claude/ChatGPT opening (Step 2)

- [ ] 3.1 TDD the D3 approval record, non-admin staff request/approval flow, small-ministry notice option, and ministry assistant policies (`#4245`–`#4247`).
- [ ] 3.2 TDD OAuth 2.1 + PKCE (`S256`) consent on Asym's host with checked client metadata list (CIMD) and admin-created IDs, 1-year/90-day lifecycles, immediate final stop, and home-domain `/api/mcp` door with `server/discover` (`#4248`–`#4251`).
- [ ] 3.3 TDD monthly-total MCP reads with narrow capability, guided app setup, read audit logging and UI, per-assistant/per-ministry DB rate/concurrency limits, and subtract-only outside-AI visibility controls (`#4252`–`#4256`).
- [ ] 3.4 TDD ministry verified active home-domain setup, health/loss/replacement handling, retention/deletion order and leak response, and Phase 17 notification entries (`#4257`–`#4260`).
- [ ] 3.5 Complete real-app trials (Claude and ChatGPT Business on synthetic data), five finance-worker pre-opening trials, `#905`/`#3552` gates, and open Claude & ChatGPT for monthly totals (`#4261`).

## 4. First assistant write: one new draft page and in-Asym confirmation foundation (Step 4)

- [ ] 4.1 TDD separate draft-page approval (`#4262`), idempotent Web Studio plain-text new-draft save command with five-draft cap and link/contact refusal (`#4263`), and staff review/human-only publication (`#4264`).
- [ ] 4.2 Complete web-editor pre-opening trials and open assistant draft pages (`#4265`).
- [ ] 4.3 Record founder decision for subsequent change kinds (`#4266`) and TDD app+DB-enforced waiting prepared changes and in-Asym confirmation UI (`#4267`–`#4268`).

## 5. Shared company connections, external links, outbound/inbound safety, and recovery

- [ ] 5.1 TDD outbound SSRF-safe HTTP client with IP pinning and no redirects, idempotent attempt locking (`"unknown"` on lost confirmation), bounded retries, and safe connect/repair/replace/disconnect lifecycles on `#2123`'s credential store (`#4269`–`#4271`).
- [ ] 5.2 Wire Phase 31 onto the generalized `public.crm_record_links` carrier and sole `recordExternalRecordLink` owner command reconciled with Phases 4, 9, and 30 (`#4272`).
- [ ] 5.3 TDD raw-body inbound webhook verification with durable save-before-ack and replay/out-of-order safety (`#4273`), plus post-outage, post-restore, and hosting-move recovery (`#4274`).

## 6. Ministry AI connection, staff chat, and AI reading rules (Step 3)

- [ ] 6.1 TDD `"Keep out of AI"` mark under Phase 10 rules and unreviewed-safety-level protection (`#4275`).
- [ ] 6.2 TDD the single server AI gateway, hard closed-record exclusions, monthly budgets/cost recording, `"AI features"` settings page, and ministry AI account connection (`#4276`–`#4280`).
- [ ] 6.3 TDD pasted-text writing help (`#4281`), existing-page AI text suggestions (`#4282`), and open the ministry AI connection (`#4283`).
- [ ] 6.4 TDD Mission Control staff chat on the monthly giving page with deterministic figure injection and zero stored chat text (`#4284`–`#4285`), complete staff comparison trials, and open chat (`#4286`).

## 7. Team-scoped giver look-ups, lists, Gemini, and staff notes to AI (Step 5)

- [ ] 7.1 TDD team/person/app subtract-only visibility ceilings, single-giver look-ups, daily giver limits and audit history, lists, and giver notice/opt-out (`#4287`–`#4291`).
- [ ] 7.2 Complete `#687` security tests with two real apps and open giver look-ups/lists (`#4292`); complete Gemini trials and open Gemini for monthly totals (`#4293`).
- [ ] 7.3 TDD giver chat readings (`#4294`), staff-note AI settings and single-giver note reading (`#4295`–`#4296`), and complete legal/provider/call-prep gates before opening staff notes (`#4297`).

## 8. Newsletter program connection and Missionary Support Feed (Step 6)

- [ ] 8.1 TDD the `"Everything loosened"` summary page (`#4298`), obtain signed newsletter-provider agreement and pre-build sketch trial (`#4299`), and TDD newsletter connection, bidirectional refusal sync, and pre-hand-over check (`#4300`–`#4302`).
- [ ] 8.2 Complete twelve-person newsletter trials and open the newsletter connection (`#4303`).
- [ ] 8.3 TDD the read-only Missionary Support Feed subscription/snapshot (`#4304`), monotonic change cursor/grouped corrections/410 reset (`#4305`), and open after `#1166` and real-product trials (`#4306`).

## 9. `asym` CLI and automation supplies (Steps 7–8)

- [ ] 9.1 TDD `asym` CLI for monthly totals with `llms.txt` and `SKILL.md` parity checks (`#4307`), complete legal review, and offer `asym` (`#4308`).
- [ ] 9.2 TDD automation registry adapter, AI step execution contract, staff's own words/AI jobs, and note-reading jobs (`#4309`–`#4312`).

## 10. D7-gated ministry programs, self-hosted copies, and open proposals (Step 9)

- [ ] 10.1 Observe one real ministry job under D7 before building ministry-program surfaces (`#4313`).
- [ ] 10.2 Once D7 opens, TDD org program credentials and personal keys, `/api/v1` reads and custom fields, generated OpenAPI 3.1 docs and date versioning, idempotent writes, Standard Webhooks delivery, and cursor catch-up (`#4314`–`#4320`), then open for the first ministry (`#4321`).
- [ ] 10.3 TDD public website giving links (`#4322`), self-hosted operator configuration enforcement (`#4323`), and track founder decisions on deferred proposals (`#4324`).
