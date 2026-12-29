# Platform Product Intent

## Purpose

Capture durable **why** for Asymmetric.al core: who the software serves, what
outcomes matter, and how we know the platform is succeeding over time. This
spec complements `AGENTS.md` (routing) and `docs/guides/architecture/*`
(structure and patterns).

## Requirements

### Requirement: Mission And Scope

Asymmetric.al MUST exist as an all-in-one platform for Christian missions organizations at any scale.

Every clause in `openspec/contracts/platform-product-intent.md#contract-41628690c5dd9ca70380` MUST apply without exception.

#### Scenario: An agent needs the north star without a product brief

- GIVEN an agent must plan or implement work without a separate product document
- WHEN they read this requirement for orientation
- THEN they treat Asymmetric.al as one connected ministry operations platform
  for Christian missions sending organizations
- AND they reject approaches that optimize a narrow feature at the cost of
  whole-ministry flow, manual glue, or tool sprawl

#### Scenario: A request assumes a customer outside the sending-org model

- GIVEN a request assumes a standalone individual missionary tenant, a generic
  nonprofit customer, or a product identity outside the support-raising
  operating model
- WHEN an agent evaluates whether to build toward that assumption
- THEN they treat it as out of scope unless leadership explicitly changes
  product truth in OpenSpec
- AND they design for organizations as tenants with missionaries as users
  inside them

#### Scenario: A tactical choice would ship faster but increase friction or glue

- GIVEN a shortcut could land sooner by pushing work onto staff, donors, or
  missionaries outside the product
- WHEN the agent evaluates that shortcut
- THEN they favor durable flow inside the connected platform over speed that
  increases friction, fragmentation, or manual glue work
- AND they document the user-visible cost if a shortcut is unavoidable

### Requirement: Long-Horizon Success

Over time, success MUST be recognizable first in ministry outcomes: missionaries reach and sustain full support, and each tenant runs its whole operation confidently in one connected system.

Every clause in `openspec/contracts/platform-product-intent.md#contract-0355e426551c156dfd70` MUST apply without exception.

#### Scenario: A tactical choice would ship faster but sacrifice trust or clarity

- GIVEN a faster path would blur financial clarity, confuse roles, or hide the
  state of important ministry work from the people who rely on it
- WHEN the agent weighs speed against long-horizon success
- THEN they protect trust, operational completeness, and clarity first
- AND they only accept short-term speed with an explicit, time-bounded recovery
  plan that does not silently become permanent glue

#### Scenario: Success metrics would reward fragmentation

- GIVEN a team celebrates shipped tickets or UI count while donors, staff, or
  missionaries still bounce between disconnected concepts or duplicate entry
- WHEN an agent interprets “success” for prioritization
- THEN they prioritize platform coherence, fewer disconnected tools, and
  operational completeness over raw throughput
- AND they treat strong donor retention and low friction as signals that matter
  as much as launch cadence

#### Scenario: Two improvements compete for priority

- GIVEN one option polishes an already-working experience and another directly
  helps missionaries reach or sustain full support
- WHEN an agent weighs them with comparable cost and risk
- THEN they favor the option that advances the ministry outcome
- AND they treat input metrics like retention or engagement as supporting
  evidence rather than the goal itself

### Requirement: Unified Platform Span

The platform SHALL unify Mission Control, Tenant-owned public Sites, the donor experience, and the missionary workspace as one ministry system.

Every clause in `openspec/contracts/platform-product-intent.md#contract-9475d9f5f1bcd7b6fd2e` MUST apply without exception.

#### Scenario: A change would improve one surface while weakening platform coherence

- GIVEN a change improves one of the four major areas
- WHEN it would silently redefine the others as out of scope, duplicate their
  job, or fork vocabulary and mental models across areas
- THEN the agent redesigns or rescopes so the four areas still read as one
  ministry platform
- AND they document cross-area impact before implementation proceeds

#### Scenario: An organization adds a regional public Site

- GIVEN a Tenant already has a Default Site and connected operational surfaces
- WHEN it adds a regional public presence with its own presentation and giving
  entry points
- THEN the new presence is a Site beneath the same Tenant
- AND it adds public presentation and attribution without creating another
  Tenant, billing account, payment identity, or authorization boundary
- AND donor accounts and authorized history remain one Tenant-wide experience

### Requirement: Audience Service And Tradeoff Priority

The platform MUST serve the ministry as a whole, including organizational staff, missionaries, donors, and public visitors.

Every clause in `openspec/contracts/platform-product-intent.md#contract-00ad7ddda9f8d69732f9` MUST apply without exception.

#### Scenario: A feature request helps one audience but risks donation trust

- GIVEN a feature request primarily benefits staff, missionaries, or internal
  workflows
- WHEN it could weaken donor-visible clarity, create ambiguous designation,
  distort gift state, or make giving feel less safe or less understandable
- THEN the agent rejects the approach or redesigns it so donation integrity
  stays intact
- AND they treat donation-flow trust as non-negotiable unless leadership
  explicitly changes product truth in OpenSpec

#### Scenario: A feature request helps one audience but risks ministry-wide clarity

- GIVEN a feature request benefits one role
- WHEN it would hide or fragment information the ministry as a whole needs to
  stay aligned on support, relationships, or outcomes
- THEN the agent favors ministry-wide clarity over narrow convenience
- AND they ensure the change still fits the unified platform span

### Requirement: Administrative Foundation

The platform MUST be built on a strong staff and operational foundation. If the
administrative foundation is weak, donor/public and missionary experiences will
also be weak.

Agents MUST NOT starve staff operational completeness to chase surface-only
wins.

#### Scenario: A shortcut would weaken the administrative foundation

- GIVEN a shortcut would ship donor- or missionary-facing polish faster
- WHEN it would leave staff without a clear operational home for the same data,
  tasks, or controls—or would push operational burden back into spreadsheets or
  side channels
- THEN the agent rejects the shortcut or pairs surface work with the minimum
  operational backbone needed so the ministry can run honestly in one system
- AND they treat operational completeness as a prerequisite for trustworthy
  downstream experiences

### Requirement: Operational And Content Sources Of Truth

At the product level, the platform MUST keep operational truth and public
content truth distinct, aligned, and non-competing.

The CRM names the platform's operational truth for ministry operations and
relationships. The CMS names the platform's public and content truth for
outward-facing presentation and story. These truths MUST reinforce one coherent
platform rather than compete with one another.

#### Scenario: A proposal would blur the operational and content truths

- GIVEN a proposal treats public content as a substitute for operational truth,
  or treats operational records as the public content truth by default
- WHEN that would make staff, missionaries, or donors unsure which truth the
  platform depends on
- THEN the agent stops and reframes the work so operational and public truths
  remain distinct and aligned
- AND they consult `platform-boundaries` for the structural ownership rules
  rather than inventing them inside this spec

### Requirement: Non-Goals And Scope Discipline

The core repo MUST NOT become a catchall for unrelated products, generic SaaS experiments, disconnected side tools, unrelated church software, unrelated nonprofit products, or standalone microsites detached from the mission-organization operating model.

Every clause in `openspec/contracts/platform-product-intent.md#contract-649d3bf8e15cdfd22875` MUST apply without exception.

#### Scenario: A request would pull the repo toward unrelated products or experiments

- GIVEN a request would add or expand a product that does not serve the unified
  ministry operating model in this repo
- WHEN it would introduce a parallel product identity, unrelated user model, or
  long-lived detour from missions-organization operations
- THEN the agent rejects the request or routes it outside this core repo
- AND they do not merge scope creep simply because implementation is easy

#### Scenario: An agent defaults to generic SaaS thinking under ambiguity

- GIVEN implementation details are underspecified
- WHEN a generic SaaS pattern would add a disconnected module, duplicate a
  concept already owned elsewhere, or optimize a single screen without a
  ministry-wide story
- THEN the agent chooses the path that preserves one coherent ministry platform
- AND they favor fewer disconnected tools and clearer end-to-end flows over
  clever one-offs

### Requirement: AI Assistance Is A Core Product Direction

AI assistance and first-class agent operability SHALL be a core foundation of the platform, enabling staff, missionaries, donors, and their authorized agents to work safely across the connected ministry system through web UIs, a Remote MCP Server, and an Agent-Native CLI.

Every clause in `openspec/contracts/platform-product-intent.md#contract-0ab10eb699a2ea91683a` MUST apply without exception.

#### Scenario: A user brings their own AI subscription to work with Core

- GIVEN a staff member or missionary already subscribes to an external AI agent
  (such as Claude, Codex, T3 Code, Cursor, or a future autonomous agent)
- WHEN they connect their agent to Core via OAuth 2.1 on Core's Remote MCP
  Server or via `asym auth login`
- THEN the agent discovers Core's typed tools, schemas, and `SKILL.md`
  guardrails and operates inside that user's exact tenant, role, and autonomy
  boundaries
- AND Core carries zero third-party inference cost and never proxies or spoofs
  consumer subscription OAuth tokens on hosted servers

#### Scenario: An agent executes work across risk tiers

- GIVEN an authorized agent token operates under Core's default risk-tiered
  autonomy policy
- WHEN the agent reads records, creates drafts, performs a scoped Tier 2 update
  with an idempotency key, and proposes a Tier 3 Stripe refund or external donor
  send
- THEN Tier 1 reads/drafts and scoped Tier 2 updates execute directly with
  `acted_by_agent` + `human_owner` audit attribution
- AND the Tier 3 action stops at a resumable HITL confirmation / MCP Elicitation
  checkpoint with an exact before/after diff unless that organization and agent
  token explicitly authorized bounded autonomous execution for that scope

#### Scenario: A roadmap choice weighs AI and agent-first investment against conventional parity

- GIVEN two directions of comparable cost, one strengthening Core's agent-first
  command/MCP/CLI foundation or AI assistance and one adding conventional
  UI-only parity
- WHEN an agent evaluates alignment with product direction
- THEN they treat AI and first-class agent operability as core product direction
  rather than an optional late experiment
- AND they still reject AI work that would weaken trust, financial truth,
  Phase 10 safety, or tenant isolation

### Requirement: Integrate proactive assistance into everyday work

Core SHALL proactively prepare useful work and automate permitted actions wherever appropriate across the product. Preparation grants no authority to act. Respect domain and organization rules, permissions, privacy, approvals, consent and cost limits. Make assistance understandable, controllable, correctable and easy to dismiss. Preserve full use without AI, human relationship judgment and quiet background success.

#### Scenario: A claimant adds a receipt to an expense

- **WHEN** background extraction is allowed and useful
- **THEN** prepare suggestions before the claimant asks, show their source and let the claimant correct, dismiss or manually enter details
- **AND** preserve claimant confirmation of the exact claim, separate from review and approval
- **AND** extraction cannot confirm, approve or post the expense

#### Scenario: Writing assistance requires the author's request

- **WHEN** a communication workflow permits AI drafting only on request
- **THEN** wait for the author to ask before drafting
- **AND** a request to draft grants no permission to send

### Requirement: Demonstrate benefit across the whole assisted task

AI capabilities MUST demonstrate meaningful user benefit against a realistic alternative. Evaluate usefulness before expanding any assisted or autonomous capability. Include checking, correcting and acting on results. Weigh quality, accuracy, completeness, mental effort, reliability, cost and time. Better decisions, stronger relationships or newly feasible work can justify assistance without time savings. Improve weak results and reconsider capabilities that consistently fail to help.

#### Scenario: Review takes the same time and misses fewer exceptions

- **WHEN** comparable end-to-end trials show fewer missed exceptions with the same total effort
- **THEN** count that improvement as a benefit and weigh it against cost and risk
- **AND** do not claim time savings or infer authority for further actions

#### Scenario: A quick draft increases total work

- **WHEN** checking and correcting a draft outweighs the initial saving and no other benefit is demonstrated
- **THEN** improve and reassess the assistance against the alternative
- **AND** reconsider keeping it if the deficit persists
