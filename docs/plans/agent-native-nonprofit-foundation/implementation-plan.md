# Asym Core: Agent-Native Missions Platform — Implementation Plan

- **Revision:** `v63` (22 December 2026). The owner has cleared it for the build.
- **Standing:** a plan, not accepted intent. Core's ADRs and OpenSpec specs stay in force until the pull request that
  needs a change amends them (§5).
- **Read with it:** [implementation-handoff.md](./implementation-handoff.md) first, and
  [acceptance-tests.md](./acceptance-tests.md) for the scenarios.
- **If you want more:** [implementation-reference.md](./implementation-reference.md) holds facts about Core, worked
  designs, examples and reasons, sorted by subject and by id. It is optional and adds no requirement. This plan is
  complete without it, and among these documents it governs.

## How to use this plan

This plan says what to build, why it matters, what must always be true, and how you can tell that it is done. How to
build it is yours.

- **You choose** the design, the names, the order, the tools, the size of each pull request and the machine you work
  on. Where the text describes a mechanism, read it as one way to get the stated result. A better way that keeps the
  result is welcome.
- **When the plan is wrong or silent,** decide what best serves its intent, correct the plan along with your change,
  and carry on. Ask the owner only when an answer would change a promise to people, weaken a protection, or drop
  something the plan promises.
- **What does not bend** is short: the protections in `BS-05` (§1A.2), sample data only until §9A allows more, and
  Core's own repository rules.
- **Core moves every day.** The facts about Core in this plan were last checked against `develop` at `8875c1d981`, on 22
  December 2026. Check a fact before you rely on it. _Watch for_ marks the ones that have already misled someone.
- **Read only what you need.** Start with §1 and §1A, then the stage you are building in §6 and the parts of §3 it
  names.
- **Ids in brackets** are search handles, shared with the reference and the tests. You never need to look one up to
  understand a sentence.

**Words with a special meaning**

- A _tenant_ is one organization on Core. A _Legal Entity_ is one organization in law inside a tenant, with its own
  books.
- An _agent_ is software that acts for one person. A _Support agent_ is always a person.
- An _agent grant_ is the permission a person gives an agent. In §3.6 a _grant_ is money from a funder.
- _Support_ is the shared inbox and the people who answer it. _Sealed care_ is a member-care case taken out of Support
  so completely that nobody outside care can tell it exists.
- The _outside journal_ is a write-once record kept outside the database (§3.5). It has nothing to do with the
  accounting journal in §3.6.
- A _command_ is a server action that changes something and enforces its own rules.
- The _predecessor program_ is `build-crm-cms-database-foundation` (#2671). Its packages are called `WP…` (§2 and §6).
- A _Phase_ is a numbered part of Core's product roadmap (`docs/prds/sitestacker-parity/roadmap.md`). A _Stage_ is a
  part of this plan. Build only the parts of a Phase that a Stage names.

## 1. What this builds

Core becomes the one platform where a Christian missions sending organization does its daily work: raising support,
receiving gifts, caring for missionaries, telling their stories, paying their expenses and keeping its books. People
can do all of it with or without AI. Agents can take on real work under the same rules as people, and can be stopped
at any moment.

The CRM, the public website and the giving foundation are already being built in Core (§2). This plan adds four things
to them: a complete missionary workspace, member care whose most private cases stay hidden from everyone else,
optional native fund accounting, and one shared vocabulary (the ontology) with one agent foundation that run through
every part of the product.

### What people will be able to do

This list is the goal of the plan. Build Acceptance (`VAL-21`, §6) shows all of it working for a sample organization.
The `BA` ids are its scenarios, and [acceptance-tests.md](./acceptance-tests.md) holds their scripts.

**A missionary**

- sees partners, commitments, gifts, support goal and next steps in one workspace, and works their own list of
  prospects (`BA-08`, `UC01`),
- writes a field report once and turns it into a published story, a newsletter and a personal thank-you that reach
  only people who agreed to hear from them (`BA-08`, `UC03`),
- submits an expense with a photo of the receipt and follows it to reimbursement (`BA-09`, `UC14`),
- asks for help in confidence, and can trust that the request leaves the ordinary inbox without a trace that anyone
  outside care could notice (`BA-06`, `UC02`).

**A donor**

- gives once, monthly, across several funds or for a banquet seat, and gets a correct receipt each time, also after a
  correction or a refund (`BA-01`, `BA-02`, `BA-05`),
- replaces the card for one monthly gift without disturbing another (`BA-03`, `UC12`),
- asks for a change on whichever channel is easiest and has it done, with little work for staff (`BA-07`, `UC13`),
- is thanked in time and personally, in a way that fits the real relationship (`UC16`).

**Staff**

- see one reconciled picture of each partner, commitment, gift, goal and assignment, limited to what their role may
  see (`UC01`),
- answer every conversation in one Support inbox, on any channel Core has,
- bring in a legacy export and end up with reliable records and organizational knowledge that people and agents can
  both understand and keep up to date (`BA-18`, `UC17`).

**A carer** receives, continues and hands over care cases, keeps private files with them, and handles a crisis, while
relationships and case boundaries stay confidential (`BA-06`, `UC02`).

**A finance team**

- chooses for each Legal Entity whether Core stays out of its books, feeds QuickBooks Online or Xero, or is its books,
  and can change that choice later without losing or double-counting anything (`BA-14`),
- runs a whole fiscal year: payouts, disputes, bank reconciliation to the cent, payables, restricted grants, month
  ends, year end and the four financial statements (`BA-04`, `BA-10`, `BA-11`, `BA-13`). Until cash and check gifts
  are built (Phase 15), Core's own books suit an organization whose gifts all come through the payment processor. One
  that banks checks can keep QuickBooks or Xero, or rehearse Core's books beside them (`BD-31`),
- pays partners abroad, with fees and partial returns recorded correctly (`BA-12`, `UC20`).

**A person who uses an agent** hands it a responsibility and not a draft to retype. The agent finds the right context,
sees which actions are open to it, does the work, asks for approval where that is needed and checks the outcome
(`BA-15`).

**An administrator**

- switches AI on or off for the whole organization, sets limits, stops any agent at once, and after a restore can see
  whether AI is on, why it may be off and how to change that (`BA-15`),
- offboards people and closes the workspace, even one with native books, and knows that a restore will not undo either
  (`BA-17`),
- keeps the freedom to leave: its own AI provider and its own choice of agents, its own copy of Core on its own
  servers, and its own payment account (`UC19`, `E1`–`E5`).

**Asym** runs many organizations side by side without one seeing or slowing down another (`BA-16`), recovers from a
disaster without reopening anything that was closed, and, once the build is accepted, charges for its service.

### What holds everywhere

1. **Missions first.** People's work comes first. An agent helps with work that people can already do in Core.
2. **One set of commands (`[M-NHI]`).** The screens, MCP and the command line call the same server commands, so every
   rule is enforced once.
3. **Agents have their own way in.** People keep the access rules they have today. An agent has its own identity and
   its own narrow access to the database.
4. **Sealed care hides that it exists.** Nobody outside care can read a sealed case, or tell that there is one.
5. **Books are a choice.** Each Legal Entity is _Not managed in Core_ (the default), _External_ or _Native_. Nothing
   else in Core depends on that choice (`VAL-16e`), and native books go live one entity at a time (`VAL-16d`).
6. **Responsibilities, not drafts.** Agents carry work through to its outcome. There is no permanent draft-only
   ceiling and no blanket approval step. Risk decides what waits for a person, and a tenant may only make that
   stricter.
7. **Nothing without a use.** Build a thing when something needs it. There is no graph database, no RDF or OWL at
   runtime and no stored AI memory until a real need appears.
8. **Open and easy to leave.** Core is AGPL-3.0, and what an organization puts in belongs to that organization.

## 1A. Scope of this build

### 1A.1 The owner's direction

The owner set the scope on 10 and 11 December 2026, and on 22 December 2026 cleared the plan to be built.

- Build the whole system into Core and make it work in a development or test environment, with realistic missions
  scenarios and sample financial records. Fix what the tests find.
- Serve Christian missions organizations. Other kinds of nonprofit come later.
- Build the ontology and the agent foundation in full. An agent finds the right context, understands which actions are
  open to it, does authorized work, gets approval where needed and checks the outcome.
- People can do everything with AI switched off.
- Cut nothing to meet a timeline. This plan carries no schedule.
- Write down what production needs (outside reviews, a CPA for each entity's opening, counsel, live activation) and
  let none of it block the build (§9A).
- An organization may close its workspace even when an entity has native books. Backups are kept, so that an
  accidental closure can be recovered from.
- Support teams and SLA policies may be retired. Retention is designed for the complete system, with clear lines
  between this build and later phases.
- Exporting everything an organization has, at any time and on its own, is a later plan. So are cash and check gifts
  (Phase 15). The archive an organization receives when it leaves (`E1`) and the closing package for native books
  (`BK-40`) are part of this build.

On 22 December the owner also approved the plan's defaults and its changes to accepted Core text (§5), reported that
the organization's CPA has confirmed the twelve accounting defaults (§9), and placed Asym's own billing after Build
Acceptance.

### 1A.2 Scope rules

- **Target (`BS-01`, `BS-11`).** Build every stage of §6 up to and including Build Acceptance, then Asym's own billing
  (Stage `2B-4a`). The first paid pilot (Stage `2B-4b`) is live use and not part of the build. The build itself
  touches no real organization's records, no live money and no live sealed care, and makes no public claim.
- **What waits, and what it holds (`BS-02`, `BS-03`).** Anything that needs an outside party, the production system or
  a real organization is in §9A. It holds live use and never the build.
- **Decisions are made (`BS-04`).** §9 lists them. The owner can change one later, and then it is ordinary planned
  work.
- **Protections do not move (`BS-05`).** Nothing in this plan relaxes tenant isolation, the hiding of sealed care,
  separation of duties, the list of things only a person may do, limits a tenant has tightened, or consent. Sample
  data is marked as sample and never mixed with real records.
- **Missions only (`BS-06`).** Build nothing for another sector. Four choices already leave room for one at no cost:
  `parties` as the one record of a person or organization, a named owner for every ontology entry, books as a state of
  each entity, and a workspace that could one day take in modules.
- **Ontology and agents in full (`BS-07`).** Every domain has a decided and tested answer to what an agent may do
  there.
- **AI off (`BS-08`).** No human workflow depends on an agent, a model or MCP.
- **Honest tests (`BS-09`).** When a test of a protection fails, fix the product. Never loosen the test to pass.
- **Nothing cut for time (`BS-10`).** A capability leaves the build only when it belongs to live use, to another
  sector, or to a trigger that has not fired (§1A.7).

### 1A.3 Built, qualified, active

- **Built** means that a stage does what its _Done when_ says in a test environment and is merged under Core's own
  rules. Nothing more is needed before the next piece of work starts.
- **Qualified** means that the matching lines of §9A are met. This matters only for live use.
- **Active** means that an organization has switched it on. Building something never switches it on.

_Watch for:_ a Core release migrates the production deployment too. It holds no real organization's data yet, but it
is not a test environment. Put everything with an effect outside Core behind a switch that a person sets. Make every
test loader, drill and stand-in refuse a database that is not a test target (§6, _Build Acceptance_).

### 1A.4 Decisions

The decisions that need a reason are in §9. The rest are in the text.

### 1A.5 Test stand-ins

Where a test environment lacks the real service or the real party, a stand-in lets the production code run unchanged.
Only an address, a key or the party at the other end differs. A protected deployment refuses every stand-in. What a
stand-in cannot show is in §9A.

Some of these need an account with a vendor. Where you have none, build against a local stand-in, note the missing
proof in §9A as still open, and carry on. A missing account never holds a stage.

- **Write-once storage (`TS-01`).** A local S3 server with Object Lock, for example SeaweedFS. Show that when several
  writers race to create the same object, exactly one wins.
- **Keys (`TS-02`).** Fresh for every run and never committed, seeded or logged. Cover tampering, rotation and an
  older key that is still needed. No key may appear in a dump, a log or a browser bundle.
- **Tokens and agent clients (`TS-03`).** The local Supabase stack with its OAuth server, and a scripted client that
  registers, signs in through Core's consent page and calls MCP. Try the same thing once, early, on a hosted
  non-production project, because it is not certain that the hosted platform accepts a role for agents (§3.4(5)).
- **Background workers (`TS-04`).** Each has its own limited database login, proved locally. Try the hosted login, and
  the password reset after a hosted restore, once on a throwaway project before live care.
- **Restores (`TS-05`).** `scripts/verify/backup-restore-proof.mjs` is the place to extend. On containers, restore
  care to a point in time, restore finance to a point in time, restore a self-hosted copy, and restore one tenant
  while another is under load. The tests call the restore of care `care-pitr` and the restore of finance
  `financial-pitr`. _Watch for:_ it is not known whether local Storage starts on a physically restored database. If it
  does not, report the restore as a logical one and leave the physical step to §9A.
- **Payments (`TS-06`).** Stripe test mode with test connected accounts, and a throwaway one for the disconnect in
  `E5`. Replay load as signed synthetic events.
- **Mail (`TS-07`).** A local recorder that answers as the provider does, including its limit for the whole account,
  so that the real throttle runs (`VAL-11b`). Check threading once in two common mail clients.
- **Accounting systems (`TS-08`).** A QuickBooks Online sandbox and a Xero demo company. CI replays recorded
  exchanges.
- **Models (`TS-09`).** A scripted client with no model runs in CI. In-app features go through the real provider path
  to a local server that answers from recordings, errors included. One run with a real model is reported per scenario
  and sets no pass mark (`FD-SCOPE-03`).
- **Payroll and bank files (`TS-10`).** Sample files, among them an unbalanced one that must be refused and a pay run
  that arrives twice.
- **People (`TS-11`).** Comprehension, satisfaction, time saved and quality of outcome need real people, so they are
  measured in live use only.
- **Load (`TS-12`).** Write the workload down before the run. Production scale is for §9A.

### 1A.6 Neighbouring work

- **Processor payouts and fees (`PW-01`, Phase 20).** Built here, in `add-accounting-exports-reconciliation`: payouts
  matched to the bank (`ADR-0050`), and which fund bears a processing fee (`ADR-0060`). The books need both.
- **Cash and check gifts and their deposits (`PW-02`, Phase 15, `ADR-0007`).** A later plan. This build leaves one way
  in for facts that another part of Core owns, and the accounts for money not yet deposited. Phase 15 brings the
  screens, the gifts and the deposits. Giving will record the gift, and banking will only move where the money is
  held. Until then, cases that need cash or checks are marked as waiting and never counted as passed. _Watch for:_
  Phase 15's first ticket assumes that the gift ledger has no SQL. `WP8b` has since built it, so there must stay one
  posting history.
- **Recurring gifts, first slice (`PW-03`, `WP12`).** Its migrations are on `develop`. Confirm that it carries what a
  card change needs (`UC12`).
- **Certified disposal (`PW-04`, Phase 18, `ADR-0038`).** This build proves on a signed sample that a disposal is
  applied again after a restore, before anything reads the restored data, and that an altered proof is refused.
  Disposal itself is Phase 18's.
- **A kind of transaction whose source is not built yet stays off,** with no manual substitute (`GL-090`).
- **Other phases keep their own changes,** among them donor-advised funds, pledges, year-end donor statements,
  personal mail, care recipes, paid events, text messaging, and the agent workbench, search and data-stewardship half
  of Phase 40 (`FD-SCOPE-01`). A view that would read one of them says that it is not available yet.
- **Two needs wait for Phase 45:** a complete, checkable copy of an organization's rows, files and books for an
  authorized person, while it is active and after it closes (`GL-126`), and reopening a workspace that was closed by
  mistake.

### 1A.7 Waiting for a trigger

None of these is rejected. Each opens when a real need appears.

- **Studies** whose question has not come up yet (§8.2).
- **Mechanisms.** A standby database that takes over by itself, stricter passkey rules (`FD-AUTH-01`), a workflow
  dispatcher (`CNS-09`), an AI that sorts incoming Support messages (`FD-TRIAGE-01`), a private record of each carer's
  caseload, procedures written by a tenant that could steer an agent (`UC17`), and ontology extras: a graph or RDF
  runtime, review sheets, vocabularies for rights and units, and the exchange formats `OpenWEMI`, `OKF` and `Onto20Q`
  (`OT-12`).
- **Missions capabilities.** Partner organizations that take part directly (`A6`, `UC09`), staff and volunteer
  coordination, optional strategy and assessments (`UC18`), wider marketing AI, and compliance automation.
- **Other sectors (`A5`).**

## 2. Starting point

### 2.1 The program this builds on

This plan continues two programs that are still being built: `build-crm-cms-database-foundation` (#2671), whose
packages are called `WP…`, and `adopt-tenant-owned-domains`, whose packages are called `N…`. Read their current state
from `develop` and GitHub, not from here. When last read in December 2026, `WP9`, `WP10`, `WP14`, `N7` and `N8` had no
merged work, and `WP3a-2`, `WP4b`, `WP5`, `WP8b`, `WP8c`, `WP12`, `WP13` and `N5` were partly merged. A closed row in
their records means that source was merged, not that the deployed system runs it.

If something this plan needs is missing there, build it. Do it in the way that program describes, so that nobody
builds it twice.

### 2.2 Working alongside it

- **Receipts first.** Correct receipt evidence (Stage `0e`) is cheap while no real gift exists. Land it before that
  program imports posted gifts (`WP13`) and before it moves to the production database (`WP11`).
- **The move to the production database.** _Watch for:_ `WP11` freezes releases and takes a fingerprint of the schema.
  A migration belongs before that point or after it, never in between.
- **Parallel changes** keep their own scope, and this plan does not replace them:
  `add-workflow-studio-program-contracts`, `add-donor-dashboard-depth`, `add-public-ministry-pages` and
  `add-donor-development`.
- **Two issues this plan closes.** Stages `0b` and `0c` meet `AL-2910` before `WP11`. Stages `2B-1`, `2B-3` and
  `2B-4a` together meet `AL-2914` before any organization pays.

### 2.3 Known defects and where each is fixed

- **Private media could reach the wrong people (`T01`).** `WP4b`, checked in Stage `0d`. Private care files: Stage
  `1A-α`.
- **Donation data could be read through GraphQL (`T02`).** `WP4b`, checked in Stage `0d`.
- **A receipt could rest on wrong evidence (`T03`).** Stage `0e` (`[M-R1]`). `WP8b` retires
  `contribution_receipt_snapshots`.
- **Care was open to too many (`T04`).** `WP4a`, `WP4b`, `WP5` and `WP14`. Eve: Stages `0b` and `0c`. After a restore:
  the restore fences and `FRC`.
- **Website media, structured data and search (`T05`).** Mostly delivered. The rest is in Stage `1B` (`VAL-20`).
- **Licence notices (`T06`).** Stage `0a`.
- **Mail and Support (`T07`).** Storage and gateway: `WP8b-3`. Finding every donor at an address: `WP5`. The sealed
  handoff: Stage `1A-β`. Consent and newsletter sign-up: Stage `1B`. Replies and fair sending: Stage `2B-2`.
- **Domains, restore and recurring giving (`T08`).** `N5`, `N6`, `WP10` and `WP12`, with this plan's parts in §3.2,
  §3.4 and §3.5.
- **Exchange rates (`GL-004`).** Before anything writes to `currency_rate_snapshots`, make it belong to a tenant, name
  the source of each rate, and protect it against change.

## 3. Target architecture

People and agents reach Core through several surfaces: Mission Control and Web Studio, the donor portal and public
sites, the missionary workspace, and MCP and a command line for agents. Member care has its own isolated pages, and
Asym's operators have their own host (`ADR-0241`). Every surface calls the same server code in `packages/api`, so a
rule is written once and holds everywhere.

PostgreSQL enforces who may see and change what. Ordinary records live in `public`, authorization in its own schema,
and sealed care in a schema the API layer cannot reach. A small record outside the database remembers what a restore
must not undo (§3.5).

### 3.1 Ontology `[M-ONTO]`

The ontology is useful organizational knowledge that authorized people and agents can understand and maintain. It says
what the things in Core are called, how they relate, which roles and policies apply, and what each action does. A
staff member who reads a button, an agent that reads a tool description and a developer who reads a command then all
mean the same thing by the same word.

It holds meanings, not records. Who a partner is, what was agreed and which Fund pays are ordinary Core records, and
authorized people and agents correct those through the commands of §3.4. An entry in the ontology changes by an
ordinary code change.

**What must be true**

- **Small, static and typed** (`OT-01`, `OT-02`). It is one package, `@asym/ontology`, that screens, the server and
  the agent tools can all import. It describes five kinds of thing: concepts, relationships, roles, policies and
  actions. It has no runtime input or output, stores no record and imports no other workspace package.
- **It describes and never decides** (`OT-03`). Permissions, thresholds, consent, tenant settings and grants stay with
  their owners. An entry points to them. A check in CI fails when an entry disagrees with the database, the capability
  registry or the field-policy manifest.
- **One set of words** (`OT-04`, `OT-05`). A button, an approval card, an agent's tool title and a help line for the
  same action show the same label. No app keeps its own copy.
- **Refusals help** (`OT-06`). People and agents get the same plain reasons. An agent also gets a structured hint on
  how to repair its call. A refusal repeats only what the caller sent and never something the server looked up. Where
  the reason itself would reveal something, the answer is one fixed refusal.
- **Care stays out of reach** (`OT-07`). No code an agent can reach can load a care entry, every care action is for
  people only, and nothing in the general entries hints that care entries exist.
- **The CRM keeps working** (`OT-08`). The CRM's seventeen concepts move in first, and `@asym/api/crm` still exports
  what it exports when the package lands.
- **It grows with the product** (`OT-09`). The feature that ships a concept or an action adds its entry in the same
  change. No stage waits for a finished ontology.

**Checks (`OT-10`).** All run locally with no model.

- No entry points to something missing, no two entries of a kind share a name, and every entry is used somewhere.
- Entries agree with the owners they describe, and screens and agent tools show the entry's own label.
- **W9** Two tenants that differ only by one sealed care case give an agent exactly the same answers and refusals
  (`VAL-18a`).
- Everything a person can do still works with AI off (`W10`, `AG-08`).
- **W11** A scripted agent can look something up, learn its actions, act, get an approval and confirm the result. A
  person doing the same work with AI off sees the same labels, refusals and records.
- An agent that follows only the hint repairs its call, and stops when it gets the same answer twice (`W12`,
  `VAL-18b`).
- **`OT-11` No command is forgotten.** Every command is marked as open to agents or for people only. CI fails on a
  command that is neither, unless it is on a short list of undecided ones. That list is empty when Stage `2B-5` is
  done.

**Not built** (`OT-12`): a graph database, an RDF, OWL or SHACL runtime, an ontology that tenants edit, and stored AI
assertions. §1A.7 lists what waits for a trigger.

**Watch for**

- The CRM's list of concepts is locked to the database enum `public.crm_link_entity_type`. Register other concepts
  beside that list, not in it, or that lock breaks (`A10`, `BK-00`).
- Two small Stage `1B` repairs sit beside this work (`VAL-20`). Write `packages/lib/seo/json-ld.tsx` afresh without
  copying the old file, because of its licence. Search text also runs neighbouring paragraphs together today.

### 3.2 Authoritative data and projections

Each fact has one home. Every screen, export and agent reads a view of it that fits the reader's role.

- **Readers.** Core forbids any grant on a database view to signed-in or anonymous users, so a new reader is a
  function. By default it runs with the caller's own rights. Sealed care and agents use audited readers of their own
  (§3.5, §3.4(5)). An agent never reads a table directly.
- **Tenant isolation by default.** CI refuses a new table with a tenant column unless the table forces row-level
  security and has its own foreign key to `public.tenants` that blocks deletion.
- **Derived text dies with its source.** Text extracted or computed from a record, such as a receipt extraction or a
  search copy, names the record it came from. When the source is disposed of, sealed or erased, the derived text goes
  with it (`ADR-0239`).

**Watch for** (`D09-08`): the field-policy manifest gives each column name one meaning across the whole `public`
schema. Plain names such as `notes`, `status`, `title` and `type` already carry the care classification. Use names
specific to the domain in new tables and register them. Let CI read the reserved names from the manifest.

### 3.3 Retrieval, context and memory

An agent should work from the records as they are now, not from a summary that may be stale or wrong.

- **Nothing AI wrote becomes memory.** The first version stores no AI-written claims or summaries as knowledge.
  Context is assembled for each request from the same authorized readers people use, so narrowing someone's access
  changes the very next answer. Lasting agent memory is added only if tests show that this approach misses a real
  accuracy need (`VAL-10`).
- **Conflicts are shown, not settled.** When two authoritative sources disagree, the reader sees each one with its
  date and its authority. The open question goes to the person responsible, through `public.mission_control_queues`.
  Nothing hints at a source the reader may not see. A person sees the same conflict with AI off.
- **Plain search first.** Use PostgreSQL full-text search and ordinary scheduling code. Vector search and solvers wait
  for their triggers (`VAL-08`, `VAL-09`). Never share a vector index between tenants (`EMP-06`).

### 3.4 Agents ([M-NHI])

People will bring their own AI agents to work, such as Claude, ChatGPT or a script. Core lets an agent help one named
person with that person's own work, under limits people set, with every action visible. Core works fully without any
agent.

In this build, organizations get no agent of Asym's own and no model that Asym pays for. People bring their agents,
and the AI features inside Core use the organization's own provider key. AI services managed by Asym, which Asym means
to sell, come later (§9A).

**What people can do**

- **A supporter** connects their own agent and asks about their own giving and receipts. The agent can pause, reduce
  or cancel their recurring gift. It can start a card change, and the supporter completes the card's own
  authentication (`UC12`). It can prepare an increase or a new gift, and the supporter confirms it in the donor
  portal.
- **A missionary** has an agent look up partners, keep contact details and follow-up tasks current, and draft
  newsletters and ministry updates. The missionary confirms every newsletter before it is scheduled and every update
  before it is submitted.
- **A staff member** has an agent find the donor behind a request, gather the facts, add notes, draft replies and
  expense claims, and prepare refunds, corrections and finance work (`UC13`, `UC14`). The staff member, or whoever
  finance policy names, approves what matters.
- **A tenant administrator** decides which agent clients may connect, which actions need approval and what an agent
  may spend. They see every agent with its sponsor, state and waiting work. They can suspend any agent, or switch AI
  off for the whole organization.

**What an agent can never do**

- Do more than its sponsor may do at that moment, or reach another tenant.
- Read, change or even detect sealed member care.
- Vote on an approval, or create, widen or approve its own authority.
- Do anything on the human-only list in (1).
- Gain authority from text it reads, such as an email, a note or a receipt.
- Reach a table, a file store or an API outside the approved commands and readers.

**How it is stopped.** The sponsor ends the grant, an administrator suspends it, the sponsor loses the role, the grant
expires, or a person switches AI off. Each takes effect on the next action, queued work included. An action already in
progress either finishes completely before the stop or is refused after it. A restore never brings back an agent
someone stopped (§3.5).

#### (1) What agents may be allowed to do, and what stays with people

An agent uses the same commands as people, with the same checks. Each command first decides who is acting. It is
either for people only or open to a person and an agent alike. A command open to both takes the caller's identity only
from verified credentials, never from the request.

- **Always for people.** Sealed care, sealing a conversation and emergency access. Granting, widening or approving
  authority, members and roles. Payment accounts, domains, site management and giving settings. Erasure, bulk export
  of personal data, restricting a publication, and approval votes. No tenant setting or grant can change this, and CI
  proves that no agent can run any of them.
- **First in line** (Stage `2B-1`). The four missionary families of Stage `1B`, which are preparing contacts and
  prospects, correcting contact details, drafting and scheduling newsletters, and follow-up tasks. Then a CRM note and
  a refund. They use Core's existing writers and never add a second one. The rest follows in Stage `2B-5`.
- **Refunds** (`VAL-00D`, `VAL-00E-S2B1`). An agent gets one dedicated refund command, tied to a Legal Entity, that
  needs the same two capabilities as the human route. Core's existing change-request and apply commands stay for
  people. A refund reaches the donor at most once, even when Stripe's reply is lost.
- **Attribution.** The person is the actor and the agent is named beside them, in the record, the audit log and on
  screen.

#### (2) Every change and every read

- **Every change** offers a preview that shows exactly what would change, and carries a key chosen by the caller. A
  repeated request with the same key returns the first result and does nothing twice.
- **A read** is checked against live permission, passes the same field limits as the sponsor's own screen, and comes
  in bounded pages.

#### (3) Wrong target, wrong action and injected instructions

- **Target.** An action that matters names its exact target and the matching amount, date or destination. If two
  targets fit, the command refuses and asks which one.
- **Action.** Authority comes from the tenant's policy or from what a signed-in person asked for or approved. An agent
  that may issue refunds still refuses one when the donor only asked for a status (`VAL-07`).
- **Injected instructions.** Everything an agent reads is data. No message, note, file or profile can grant authority
  or get past a limit, an approval or the human-only list.

#### (4) Permissions stay simple for now

The capability registry in code stays the authority (`ADR-0210`). A tenant administrator does not receive care access
by default. Permissions that tenants configure themselves wait for Phase 12 (`VAL-02`).

#### (5) Identity, grants, approval and limits

**Identity and grants**

- An agent has its own identity and its own restricted database role, `asym_nhi`. That role can run approved commands
  and readers and nothing else.
- A person sponsors each agent through a grant. One credential has one grant, so ending it stops that agent and
  nothing else. A grant names what the agent may do, may only narrow the sponsor's own authority, always expires, and
  carries spending limits where money is involved.
- When the sponsor leaves or their role changes, the grant stops until they authorize it again.
- Staff who administer policy, limits, allowed clients or other people's grants need fresh proof that they are
  present. A missionary or donor manages their own grant after a recent sign-in check. No agent token can create or
  widen a grant.
- A donor's agent reaches only that donor's own records.

**Legal Entities** (`add-phase-12-entity-scope-substrate`, `A7a`)

- An action on an entity's money names the entity and touches only entities the caller is assigned to. A missing
  entity is refused.
- When a tenant has exactly one Legal Entity, its active staff are assigned to it automatically. With none or several,
  nobody has access until an administrator grants it. Adding a second entity takes no access away. Donors and
  missionaries are never assigned to entities.
- A grant may narrow its sponsor's entities. It reaches non-financial records that belong to no entity only if the
  person who created it said so.

**When a person must approve.** Every action has one of three tiers (`ADR-0240`).

- **Tier 1, read and draft,** runs at once.
- **Tier 2, routine changes,** runs at once. The tenant or the grant can require approval for any of them.
- **Tier 3, consequential actions,** waits for a person. It runs without one only when the tenant and the grant have
  both opted in, finance policy asks for no approval for that kind of action, and the amount is inside every limit.
  The tenant's opt-in is off by default.
- **Two different people** must approve when the amount is strictly above the tenant's dual-approval threshold (a
  setting Core does not have yet), when it is in another currency than the threshold, or when finance policy asks for
  separate duties or stronger approval for that kind of action. No grant or opt-in changes that.
- The strictest rule always wins, and a check the tenant has relaxed for people never relaxes the rule for an agent.

**Approving**

- The approver sees a preview Core composed, never text the agent wrote, and approves exactly that. If the grant, the
  tenant's rules or finance policy has changed since, the request expires and must be prepared again. An approved
  action runs exactly once, also after a crash.
- A vote belongs to a person, so two logins of one person count once. The grant itself is never a vote. The sponsor
  may cast one, but nobody can be both of two required people. For refunds and corrections of posted gifts, where the
  tenant uses one approver, a person who holds the approval right acts directly, without a request (`ADR-0245`). A
  request that a person did make is always decided by someone else. This changes no rule that asks for a second
  person, such as the limit above or the rules for expense claims and the books (§3.6).
- What an agent prepares on a donor's or missionary's own record is confirmed by that person alone, in their own
  portal, whatever the tenant's approval policy. Staff cannot confirm it for them.

**Spending.** A grant that can move money has a limit for each action and for each day, in one currency. Agents acting
at the same moment cannot together pass it, and a retry is never counted twice.

**Reads and queued work.** Each agent reader returns what its sponsor could see and no more, which a test proves for
staff, missionary and donor sponsors. Until Support clearing exists (§3.5), no reader returns Support messages,
inbound email or anything linked to them. Queued work keeps a reference to the grant and never a token, and is checked
again when it runs.

**Connecting an outside agent**

- Speak standard protocols, so any conforming client works: MCP over Streamable HTTP, and OAuth 2.1 with PKCE,
  protected-resource metadata (RFC 9728), server metadata (RFC 8414), resource indicators (RFC 8707), step-up
  authorization (RFC 9470), dynamic client registration (RFC 7591) and Client ID Metadata Documents. RFC 8693 defines
  the claim that names the agent. The `asym` command line offers the same actions.
- Each organization's API and MCP endpoint live on its own domain. Sign-in and consent live on a name Core controls. A
  token issued for one organization is refused at another (`BD-14`, `A2`).
- The client's token names the person as subject and the agent as actor, is short-lived, and belongs to one grant.
- The token Core's server uses at the database carries the agent role, the tenant, the agent, its sponsor, the grant
  and the most it may do. A token missing any of these is refused. The tenant comes from the token, never from the
  header that people's sessions use.
- Agent clients are public clients, so they hold no client secret and rely on PKCE. The service-role key, the signing
  keys and the internal database token never leave the server and never appear in a browser bundle, a command-line
  package, a log or a reply.

**Watch for**

- Supabase's OAuth server is switched off in `supabase/config.toml` today.
- An access token from that server carries the role `authenticated`. Whoever holds it can call the database API as the
  person, past every command, so it never goes to an agent client. The server also accepts a used refresh token again
  for a few seconds (`refresh_token_reuse_interval`), which the tests forbid.
- Supabase's guide to custom token issuers names only the `authenticated` and `anon` roles. Prove early on a hosted
  project that a token for the agent role is accepted at the database API and refused by Realtime, Storage, Edge
  Functions and GraphQL (`TS-03`). If you need another route, the agent must still run as the same restricted role
  behind the same commands, never as the service role.
- PostgreSQL lets every role run a new function unless you revoke that. CI must fail when the agent role can run
  anything off the approved list, or when the service role can run a command as an agent.
- `public.contribution_approval_policies` has a timestamp and a version for one setting, but no version for the policy
  as a whole. A waiting approval must expire when any rule in it changes, so do not rely on a timestamp that a writer
  can forget.
- Donors hold no capabilities today, so their agents need new ones limited to their own records. Never route a donor
  through staff proof.
- Missionaries' own-ministry commands check the one capability `partners.add` or none at all, and Support is guarded
  by the broad `admin.dashboard.access`. Both need capabilities of their own before an agent may be granted them
  (`A4`).
- `tenant_guard.begin_human_command` and the session helpers beside it are pinned by a completed security review in
  `docs/security/staff-session-claim-review.json`. Add the agent's path beside them. An edit to them reopens that
  review.
- Core's finance commands already take their database locks in a fixed order. Follow it, or people and agents will
  deadlock. Prove safety with tests that race an agent's action against revocation, suspension, a policy change and a
  role change (`A7b`).

#### (6) Agents in every domain

Every domain gives an agent the same five abilities, tested with a scripted client and no model (`AG-01`, `AG-09`).

- **`AG-03` Get context.** An agent reads only through approved readers, and learns what words and actions mean from
  the ontology (`R-1`).
- **`AG-04` Learn what it can do.** Discovery lists exactly the actions this caller may use now, with the approval
  each needs. A refusal never reveals whether a target exists. Actions for people only are not listed (`D-1`).
- **`AG-05` Act within authority.** Take away any one required permission, from the sponsor, the grant or the token,
  and the action is refused with no effect. What the preview showed is what changes (`A-1`).
- **`AG-06` Get approval.** An action that needs a person changes nothing until that person decides. People decide in
  Mission Control, or in their own portal for their own record. Each domain has one place where its requests are
  decided, and a shared one never bypasses a domain's own checks (`P-1`).
- **`AG-07` Confirm the result.** A result is a preview, a draft, waiting for approval, done, refused, or not yet
  known. An agent reports success only after reading the record back. Something sent to a provider stays _not yet
  known_ until the provider confirms it. After a lost reply the agent checks what happened and never tries again under
  a new key (`V-1`).

**`AG-02` Where agents start.** A tenant may tighten this table. The only thing it can loosen is the Tier 3 opt-in of
(5). A row starts when the human feature behind it exists, and each newly opened command gets a security review.

| Domain                    | Reads and drafts (Tier 1)                                                                  | Changes directly (Tier 2)                            | Prepares for a person (Tier 3)                                                     | People only                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| People and CRM            | People, households and donors its sponsor can see, and an import's status. Suggest a merge | Add a note, edit fields                              | Merge duplicates                                                                   | Worker safety, erasure, imports (`ADR-IM-011`)                                                       |
| Missionary workspace      | Partners, tasks, activity, library, giving summary. Draft a newsletter or ministry update  | Correct contact details, add a partner, manage tasks | Scheduling a newsletter, submitting an update, follower decisions, profile changes | Reviewing a submitted update                                                                         |
| Giving                    | Gifts, receipts, holds, request status, settlement status                                  | None                                                 | Refund, correction, posting, resolving a hold, resending a receipt                 | Votes, settings, work parked at the provider, settlement (`PW-01`). Deposits are not built (`PW-02`) |
| Recurring gifts and cards | The donor's own                                                                            | Pause, reduce or cancel, for that donor              | An increase or new gift, for that donor. A cancellation the donor asked staff for  | The cardholder's authentication                                                                      |
| Field Accounts            | Balances, claims, cycles. Draft a claim from a receipt                                     | None                                                 | Reimbursement, closing a cycle                                                     | The claimant's confirmation, approving a claim (`BD-16`)                                             |
| Books of Record           | The list in §3.6(4.9) (`GL-138`, `GL-154`)                                                 | The same list                                        | The same list, External releases included                                          | What §3.6(4.9) keeps for people (`GL-136`, `GL-137`), and import mapping                             |
| Communications            | Drafts, status and counts, never a list of recipients                                      | Record an opt-out someone asked for                  | Send a donor email                                                                 | Opt-ins, wider consent, lifting a suppression (`ADR-0220`)                                           |
| Support                   | Threads a person has cleared (§3.5)                                                        | Ticket work                                          | A reply. A macro counts as its most serious step                                   | Inbound routes                                                                                       |
| Member care               | None                                                                                       | None                                                 | None                                                                               | Everything (`VAL-18a`)                                                                               |
| Files                     | Permitted files, as untrusted data                                                         | Attach                                               | None                                                                               | Holds. Disposal is not built (`BD-12`)                                                               |
| Tenant administration     | Its own grant, tiers and waiting requests                                                  | None                                                 | None                                                                               | Every change, the AI switch included                                                                 |
| Leaving Core              | Status (`E2`)                                                                              | None                                                 | None                                                                               | Export, close, disconnect                                                                            |
| Public sites              | What its sponsor can see                                                                   | Draft, where Core has a draft command                | Publish                                                                            | Payload pages, review decisions, domains                                                             |
| Platform operations       | None                                                                                       | None                                                 | None                                                                               | Everything (`A8`)                                                                                    |

**`AG-08` AI can be switched off.** One switch per organization stops every agent and every AI feature inside Core,
and no human work.

- This build adds four AI features inside Core: reading an expense receipt, reading a vendor's bill, explaining a
  figure in the books, and helping to draft a newsletter. Each one proposes something that a person accepts or
  changes.
- Only a person in that organization changes the switch, with fresh proof. An Asym operator never does. Until someone
  changes it, AI is on. That alone starts nothing, because an agent needs a grant and an in-app feature needs a
  credential, and people create both.
- While AI is off, no data goes to a model and no agent call is accepted. Queued agent steps wait. People may still
  decide a request that an agent had prepared, and an approved one is carried out, because a person decided it. Work
  already committed is delivered. Each AI feature shows the manual way. Ordinary automation that uses no model carries
  on, and so does Eve.
- Build the switch before the first in-app AI feature and before the first agent (`PR AI-0`).
- After a restore that lost the live database, AI is paused for every organization until a person there with the right
  to change the switch chooses. Otherwise a tenant that had turned AI off would come back switched on, because no
  backup can show the later choice. The pause does not overwrite the stored setting. Turning AI on revives no grant
  and no prepared request. A provider credential comes back into use only when a person who may manage credentials
  confirms it and sees which features will use it. That can be the same person in the same step.
- _Test_ (`AO-1`): every human journey runs with AI off, no grant and no credential. With a working credential in
  place, a call that succeeded before the switch is refused after it and nothing leaves Core.

**`AG-09` Two clients.** One scripted client gates CI. An MCP client that Asym did not write must get the same results
(`VAL-05`). One run with a real model is reported and sets no pass mark (`FD-SCOPE-03`).

**`AG-10` Oversight.** A sponsor can pause their agent while away. An agent hands what it cannot settle to a person,
and never includes sealed content. When someone changes a guardrail, every request prepared under the old one expires
(`UC17`).

**`AG-11` Sample organizations** exercise every approval path: a single finance person, separate duties with a
two-person threshold, one person with two logins, AI off from the start, grants in every state and a grant with a
spending limit. No sample turns Tier 3 on or arrives with votes already cast.

**Watch for**

- Core has two in-browser agent bridges, in Mission Control and in Web Studio. They act inside the signed-in person's
  session with their own permission lists. They get nothing from the table above, keep the lists they have, and must
  also stop when AI is off.
- Payload pages are written under the CMS's own database role, so the check that every command is decided cannot see
  them. That is why they stay with people.
- `tenant_guard.decide_contribution_change_request` decides posted-gift requests only. It stays the only way to decide
  those. Today it takes one decision and compares logins and not people, so it has to learn both rules of (5).
  Posting, holds and receipt resends need a decision path of their own.

### 3.5 Sealed member care and confidentiality

Missionaries and their families sometimes need help they cannot ask for in the open: a marriage in trouble,
depression, abuse, a crisis in the field. This section serves them, and the few carers who help them. If word gets
out, people are hurt and others stop asking. So Core promises more than locked records. Nobody outside care can even
tell that a sealed case exists.

A _carer_ is a person approved for member care. A _sealed case_ is a care case that only the people named on it can
open. To _seal_ a Support conversation is to move it into a sealed case and remove every trace of it from Support.

| Person or program                                    | Can see                                                                                                                                                      | Cannot see                                                                                                                                               |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A carer named on a case                              | That case, and everything linked to it                                                                                                                       | Sealed cases they are not named on                                                                                                                       |
| Another approved carer                               | Care records that are not restricted to named people or to their author                                                                                      | Any sealed case, or that one exists. (3) says when a care steward learns of one                                                                          |
| A Support agent                                      | Ordinary Support work. If they started a seal, a private notice that it finished or did not                                                                  | The sealed conversation, its replies, or anything about the case. To them it is a conversation that does not exist                                       |
| An administrator                                     | How many people hold care access, and which carers await approval                                                                                            | Any care record or any sign of one, unless a second person has approved them as a carer (a sole administrator may approve themselves, as (1) describes)  |
| A platform operator, with or without a support grant | That a tenant's care access waits to be confirmed after a restore. If the database was lost, also that a carer they are asked to confirm leads a sealed case | Care content or counts, and at any other time any hint that a case exists                                                                                |
| Any agent, a carer's own included                    | Nothing. Every question about care gets one fixed refusal, whether or not a case exists (`VAL-18a`)                                                          | Everything. No care content reaches an AI model                                                                                                          |
| A thief with a stolen login                          | What that login's owner may see, until the login or the approval is ended                                                                                    | More than that. Approving a carer, opening emergency access and starting a seal also need fresh proof of identity                                        |
| A thief with the web server's database key           | What ordinary server code can reach outside care                                                                                                             | Any care record, because that key has no rights there, or which senders and threads were sealed. They cannot change or delete the outside journal either |

Four limits are honest ones. A person who read a conversation before it was sealed can notice that it is gone. The
mail provider keeps its own copy of mail it received and sent, and whoever can open that account can read it. After a
lost database, the operator who confirms a case's lead learns that the case exists. A full copy of the database holds
care text, so protect every backup as you would a care record.

#### (1) The care compartment `[M-CARE]`

Care records live apart from everything else in Core, and only a carer whose authority is current can read them.

**Who may read and write**

- Only the people named on a sealed case can open it. That covers its notes, goals, activities and files, and every
  new pastoral or crisis record. Every other care record needs `care.access`, which no administrator holds by default.
- Holding the member care role is not enough. A person must have approved this carer, and the approval ends by itself
  when the carer's role or membership changes or the database is restored. Nobody has to remember a cleanup step.
- Existing carers get no automatic approval. Until a person approves them they are refused care, and Admin says in
  neutral words that approval is awaited (`VAL-00A-S1`).
- A request about a case answers the same way whether the case is missing or the caller is not allowed. That includes
  the error, the counts and the length of the answer.
- Every read of care is recorded, and that record is itself confidential.

**How someone becomes a carer**

- A person approves them, with fresh proof of identity. Where there are two or more administrators, one proposes the
  carer, a second one approves, and nobody approves themselves. Count people, not logins.
- A sole administrator may approve alone. That leaves a loud audit entry and sends a notice to a reviewer outside the
  organization.
- Either way, the screen shows how many people hold care access.
- A staff member who becomes a carer keeps their ordinary work and permissions unchanged, and does not become an
  administrator.
- An invitation to the care role needs an approval for that person in that organization. If the invitation ends in any
  way other than acceptance, the approval ends with it.

**Emergency access**

- An approved carer who is eligible for emergencies can open one person's care record without being named on the case
  (`BD-08`). They need fresh proof of identity and a written reason. The access is read-only and lasts at most four
  hours.
- Every named participant, the case lead and the clinical escalation contact are alerted at once. A record that nobody
  can alter is kept for later review.
- The reply to the request is the same whether or not a sealed case exists. Only the opened record shows what is
  there.
- Only a person can open it. It is refused while the organization is being restored.

**Records**

- A case belongs to a Party (Core's record for any person or organization), so a spouse, a child and a missionary are
  all handled alike. Each participant's purpose and qualified role are recorded.
- A care record survives the departure of its subject or its author (`ADR-0239`). Erasing a person never fails because
  a care record exists, since the failure would reveal it.
- Older private notes stay readable only by their author, while that author is an approved carer. Older pastoral and
  crisis records keep today's rule about which carers may read them, and those carers also need a current approval.

**Care files**

- A care file has no public address. Core checks the reader's authority on every request, and an old link gives
  nothing. Files open only as downloads, never inside the page, until Core can process hostile files safely for care.
- The identity that uploads a file can add it and do nothing else. It cannot read, list, replace or delete (`B-2`).
- A file counts as received only when Core has read it back and found the bytes unchanged.
- No file is accepted for an organization that has no care-file policy (`BD-26`). Each file keeps the policy, purpose
  and source it was admitted under, even if the policy later changes (`BD-12`).
- Database backups do not include stored files. Core therefore accepts no sealed file or carer's upload until the
  scheduled second copy covers the care file store. After a restore the files come back unchanged, a removed carer is
  still refused, and no other organization can reach them.
- This plan sets no list of file types and no size limit. If your storage or mail provider has one, tell the person
  plainly, and never drop a file in silence.

**Nothing leaks through a neighbour**

- The general CRM shows nothing that comes from care, so `public.crm_relationships_page` loses its care branch.
  General person records have no care fields. A care event stays inside care and never enters the shared communication
  history (`ADR-0221`).
- Expense and accounting records carry no care content.
- The missionary's own workspace shows no care record.
- Existing care data moves out of the `public` schema: the care columns on `public.missionaries`, the
  `public.member_care_*` tables, and what `public.media_assets` and `public.media_uses` record about images in care
  notes. Row-level security on tables left in place was rejected, because the API layer and generated types could
  still describe them. Every reader moves in the same change, and nothing written during the move is lost.

**Watch for**

- Core ends invitations in several places, not only in the revoke commands. Losing administrator rights, removing the
  issuer and changing a role do it through triggers. A trigger that fires only on `UPDATE OF status` misses the
  removal of an issuer, because another trigger makes that change.
- Core writes the membership before it marks an invitation accepted. If the approval check runs in between, it refuses
  a legitimate carer.
- Some existing readers test only for the care role, among them `authz.caller_member_care_tenant_ids()` and two
  Storage policies. Find every such reader from the database and make it check the approval too.
- Core's tests delete tenants. A trigger on `public.tenants` that adds a care row for each tenant breaks them.
- `public.account_claim_status` did not check that the tenant is active. Fix it if it is still so.
- Core already keeps images with care notes and shows them inside the page. They are care files too.
- Supabase's service key ignores Storage policies. A care file in a bucket that the web server's general key can open
  is not protected, whatever the policy says.

#### (2) Keeping Eve and care pages apart `[M-SHELL]`

Eve is Asym's internal engineering assistant, and care pages show the most private data in Core. Neither may share
space with code that was never built to keep their secrets.

**Eve** (`AL-2910`, `ADR-0241`, `A8`)

- A tenant's Admin has no Eve in it. Eve's settings page and session address answer only on the operator host, and
  every Eve request checks that the caller is an operator.

**Care pages**

- Care pages have their own shell, which checks care access and shares no browser state with the rest of Mission
  Control. Only the care pages move, because moving the rest of Admin is a far larger change for no gain.
- No care data is sent, prefetched or cached before the reader's right has been checked for that request
  (`VAL-00E-S1A`).
- Entering or leaving care loads a new document, so care content never sits in a document where session replay is
  running.
- Care responses are never cached and send no referrer. The browser stores nothing that identifies a case, a request
  for help or a person.
- No error report, trace, replay or session record leaves a care page. Telemetry from other pages and from the server
  never holds a care address, not even for the click that enters care. Compare with an ordinary page, so that a broken
  telemetry setup cannot pass the test.
- One shared rule decides what counts as a care address. It gives the same answer for every form an address can take,
  with or without the tenant prefix or the `/admin` mount (`FD-HOST-03`).
- When a Support conversation is sealed, purged or closed to a reader, open tabs drop it. They are told only that
  conversations changed. Ordinary resolving keeps its detail and history.

**Watch for**

- Admin runs with `cacheComponents`, so `usePathname()` must not enter `TenantLink` or `useCrossesSegment`. The care
  check has to work without it.

#### (3) The sealed handoff, the outside journal and restores

People in trouble write to whatever address they know, which is often Support. A Support agent who sees such a message
can hand it to member care, and from then on Support holds no trace of it. No crash, restore or stolen credential
brings it back. `VAL-00C` tests this part.

##### The seal `[M-SEAL]`

An authorized person chooses _Transfer to Member Care & Seal_ on a conversation. How you build it is yours to design.
These things must be true of it.

- **It hides first.** From the first moment, every ordinary reader sees what they would see for a conversation that
  does not exist. No new mail goes out on it.
- **It ends one way.** Every seal ends as sealed or as returned to Support, never both and never half. This holds when
  a machine dies at any point, when an answer from storage is lost, and when two processes try to settle the same
  seal.
- **The intent is recorded outside first.** The outside journal holds the intent before anything moves, so a restore
  cannot forget the seal. The record names nobody and holds no care content. If Core cannot tell whether the journal
  took the record, the conversation stays hidden until it can.
- **Only a person can start a seal.** Whatever finishes an interrupted seal cannot create one, even with its own
  credentials stolen (`BD-27`).
- **Files are safe before anything is deleted.** Each file is copied from the mail provider into the care file store
  and read back. If the provider's list of attachments failed or is incomplete, that never counts as "no attachments".
  A file that was already gone before the seal is recorded as absent. One that the provider has since lost keeps the
  conversation hidden (`BD-10`).
- **No policy, no file.** Where the organization has no care-file policy (`BD-26`), a conversation with a known file
  is refused before it is hidden, and the person is told why. If a file turns up later, the conversation stays hidden
  until there is a policy, and then the same seal continues.
- **Removal is one step.** The conversation enters care and leaves Support in the same transaction. Core says "Sealed"
  only after that, and repeating the request gives the same answer.
- **The person seals what they read.** Core checks this in the same step that hides the conversation. If something
  changed after they looked, nothing is hidden. They see what is new and can seal again.
- **An interrupted seal finishes by itself.** Once the intent is in the journal, recovery completes the seal and never
  undoes it. The target is one minute after nothing holds it back. Before it shows anyone the content, it checks that
  the chosen carers are still approved. If they are not, the content waits for care review and is shown to nobody.
- **If the person vanishes before the intent is recorded,** the conversation stays hidden for a short grace period, so
  that they can repeat the request and finish. The target is 15 minutes. After that it returns to Support and they are
  told. Whether it should wait for a care lead instead is a clinical and legal question (`BD-10`, §9A). Build the
  timed return until they answer.

##### What a seal must clean

- The list of places comes from the database itself, never from this plan. A link the database cannot show, such as an
  id inside JSON or text, goes on a short list kept with the code. A new table that could hold Support content fails
  CI until someone decides what a seal does with it.
- A place left out of the seal needs a check that fails when its reason stops being true.
- Matching audit entries first move to a private archive. Only the leads of that case and authorized legal disclosure
  can read it.

##### Hidden means missing

- Every path treats a conversation that is being sealed as missing: lists, counts, search, exports, bulk actions,
  background jobs, server-side readers and agents. Every writer refuses or skips it. Find these paths from the
  database, and test each one while a conversation is hidden.
- No staff action may succeed or fail differently because something hidden exists. Deleting a Support team or SLA
  policy therefore always retires it, used or not (`BD-10`). No staff command deletes a person's profile outright.
- When one seal ends, anything that another unfinished seal still covers stays hidden.
- Changes to messages, attachments and labels cannot slip in while a seal is taking hold.
- These checks run on every Support read and audit write, so hold them to the load targets of `VAL-11-1Ab` (§8).

##### Mail that arrives

A reply to a sealed conversation must never appear in Support first. Core therefore holds all inbound mail privately
until it knows where the mail belongs.

- Mail that is still being sorted is invisible to staff, on `/workflows` and in `public.workflow_dispatch_requests`
  too, even when fetching its body fails.
- Core recognises replies to a sealed conversation from a private list kept with the care records. Only the part that
  sorts incoming mail can use it. Nothing else can read it, or ask it whether a sender or a thread is sealed.
- A reply that arrives at the same moment as the seal is treated as arriving either before or after it. Mail already
  received and not yet routed is covered too. Mail for a conversation being sealed, or an organization being restored,
  waits privately and is sorted once when that ends.
- Mail that clearly belongs to one care case joins it. Mail that might belong is never attached or released by itself
  (`REQ26-D01-R04`). It waits, unseen by Support and agents, for a named carer to decide.
- Care uses reserved reply addresses that no Support route may claim. A reply to one goes to its care case and never
  to Support, whatever thread it quotes and even if it was meant for Support. If it could belong to two cases, it
  waits for a carer. If Core no longer knows the case, as after a restore, nobody can read the reply until it is tied
  to a verified case (`B-3`).
- Before Core knows which organization a message is for, only the provider's own delivery id proves a duplicate. Two
  different messages can share a `Message-ID`.
- A message with attachments and an empty body is processed normally (`REQ26-D01-R03`).
- When this goes live, no old server still running may put mail straight into Support.

##### Mail that goes out

- After a seal, a carer named on the case can still answer by email. A person sends it with AI off. It leaves nothing
  in Support, `public.email_send_logs`, `public.audit_logs` or the communications history. Consent still applies, and
  a refused send is recorded only inside care. Repeating a send never sends twice.
- An email that was already on its way when the seal began may settle before the content is removed. The target is at
  most ten minutes. No other email leaves.
- Later bounces and complaints about sealed mail still count, through a private record without the message.
- The mail provider gets the same answer for a first delivery, a retry, a sealed message and an unknown one. Core
  keeps no more of a settled callback than an opaque id, for as long as retries need it. The target is 30 days.

##### The notice `[M-NOTICE]`

Only the person who started the handoff gets a notice (`BD-11`, `FD-CARE-01`, `B-4`). It says whether the handoff
completed, and it names no conversation, case, sender or subject. A notice to all staff would announce every seal,
because nothing else makes a conversation vanish.

##### The outside journal `[M-WORM]`

A backup restores the past, and in the past a removed carer still had access and a sealed conversation was still in
Support. The journal is how Core remembers what must not come back. It is an append-only record kept outside the
database and its backups.

- A record is written once. A retry never makes a second version. Neither Core nor an administrator of the storage
  account can change or delete one. Use S3 Object Lock in Compliance mode, because Governance mode lets a privileged
  account delete. Governance mode is for development and CI only (`FD-WORM-01`, `TS-01`).
- Records outlast every backup that could still be restored. They hold ids and never care content or personal data.
- Each organization's records have a known order, so a gap shows.
- The event and its place in the journal are committed together, so no event is forgotten. An event that stays
  unacknowledged raises an alert. The target is one minute.
- Core never says that something is permanently recorded until the journal has it. An outage does not stop anyone from
  closing, revoking or stopping something, a donor's recurring gift included. It takes effect at once, and Core says
  that the permanent record is pending. A seal that has not yet recorded its intent waits, still hidden.
- **Replay can only tighten.** After a restore, every record is applied again before anything reopens. No record ever
  grants access.
- The parts that write the journal and finish seals hold no general database key, and the web server does not hold
  theirs. One break-in never gives an attacker both sets of rights.

| What is recorded                                                                                         | What stays closed after a restore that lost the source          | Who reopens it                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A workspace was closed                                                                                   | The whole workspace                                             | An independent operator confirms whether it was closed. A closed one stays closed                                                                            |
| A file or record was disposed of                                                                         | Document viewing and export where disposals apply               | A records steward, against the signed proofs of disposal (`PW-04`)                                                                                           |
| An agent's authority ended, or an administrator suspended the agent                                      | Every agent grant, unattended actions and AI itself (`AG-08`)   | Each grant's sponsor authorizes it again, and a suspended one also needs an administrator. A person allowed to change the AI switch ends the pause           |
| A carer was removed from a case, or emergency access was opened                                          | All care, and every sealed case                                 | An operator, then each case's lead, as the restore rule below says                                                                                           |
| A donor stopped a recurring gift (`WP12`)                                                                | Recurring charges                                               | Reconciliation with Stripe. Finance instead, where the organization has disconnected Stripe, or where a stop may have reached neither Stripe nor the journal |
| An account link was revoked, or a membership was ended or narrowed                                       | Sign-in and access to the workspace                             | An operator or administrator, after checking the list of people and links                                                                                    |
| A receipt number was issued, or a receipt file was made                                                  | Issuing receipts, and each missing original                     | Finance, after reviewing the gifts of the lost interval and each missing original                                                                            |
| An organization's payment account was connected or changed                                               | Payments that no known account explains                         | Finance, once every connected account can be reached                                                                                                         |
| A period was closed, a statement issued, books changed hands, or an entry was made directly in the books | That entity's books, as §3.6 says (`GL-160`, `GL-164`, `BK-41`) | Finance, after the books have been verified                                                                                                                  |
| A seal was intended, completed or undone                                                                 | The conversation                                                | Nobody. Recovery finishes the seal, or honours the record that it was undone                                                                                 |

##### The restore rule `[M-RESTORE]`

**A restore may never bring back what someone closed, revoked, sealed, erased or spent, and may never lose what was
posted or issued.** Other sections point here.

It holds for every kind of restore: the whole database to an earlier time, one organization while others keep working
(`TS-05`), and an organization that hosts Core and restores on its own servers. A self-hosted installation follows the
same rule with its own journal and its own operator. Without a journal it cannot keep the rule, so it may not turn on
sealed care, production agents or Native books.

- **A restored database finds out for itself.** When Core starts, it compares the database with the journal and stays
  closed if the journal holds something the database does not know. Nobody has to remember a step. If it cannot reach
  the journal, it goes on only when it can show that this was an ordinary restart and not a restore.
- A restore may undo an overwritten value, an accidental deletion that no disposal or erasure covers, and a mistaken
  later addition.
- It may not undo a seal, a revocation, a closure, an erasure, a posted financial record, an issued receipt, money
  already spent from a limit, an ended agent grant or a hard period close.
- A restored organization is closed to ordinary work, to background work and to the mail and charges they would send,
  until the journal has been replayed and an operator ends the restore. Restoring never opens a workspace that was
  closed, and nobody can change its status by another route meanwhile.
- Authority granted before a change cannot be used after it, even if the restored rows look the same. No caller can
  set or reset the marker that Core uses to tell.
- Restoring one organization changes nothing for another.

**If the source database still exists,** Core can read what happened since the backup. Once that has been carried over
and the journal has every event, ordinary work reopens without a review of each item. If the source is gone, the last
changes may be recorded nowhere, so everything in the table stays closed until the person named there confirms it. If
Core was shut down cleanly first, with every event in the journal, the table's other rows can reopen on that evidence.
Care and the AI pause still wait for a person.

**Care after any restore**

- All care access is off, because the restored list of carers may be out of date.
- An operator confirms each carer by name, after the organization's _care steward_ has vouched for them. There is no
  "confirm all", and operators never confirm themselves. The operator sees no care content and no count of cases. Only
  a request to confirm a lead, after a lost database, tells them that a case exists. An ordinary approval admits
  nobody until this is finished. The target is four hours.
- A _care steward_ is someone the organization named beforehand and approved as it approves a carer. Vouching opens no
  care record, so they can do it while their own care access is off. The operator first checks with the organization
  that they still hold the role. A steward learns only that a case exists and who leads it, and never vouches for
  themselves. Core asks for one when an organization sets up care, and for a second if the first also leads cases.
- If the source still exists, the leads it shows as current get their cases back in one step, once each has been
  confirmed by name as a carer. Former leads stay out. The step shows the operator neither who leads a case nor how
  many there are. Each lead then readmits the others on the case (`E3-care`).
- If the source was lost, sealed cases reopen one at a time. A care steward vouches for the case's lead, the operator
  confirms that lead for that case only, and the lead then readmits the others. Where the organization has named two
  care stewards, both vouch, except that neither vouches for themselves. There is no bulk shortcut. The clinical and
  legal owners confirm this before live use (`PQ-08`).

**Seals after a restore**

- Every seal the journal knows, and does not record as undone, is completed again before anyone reads, exports or
  sends. Nothing returns to Support.
- A seal can lose content that was newer than the last backup (`B-3`). Core then keeps what survives, records the loss
  for care review and leaves nothing stuck.
- A recovered file is kept, but shown to nobody and flagged for care review, if Core cannot prove which case and
  policy admitted it. Matching bytes alone are not proof.

**Receipts and payments after a restore**

- Core issues a receipt as soon as it is made. Its number and the fingerprint of its file go to the journal like every
  other event, and an outage never holds up a donor's receipt.
- After a restore that lost the source, issuing stays closed until Finance has reviewed the gifts of the lost
  interval. New numbers then start far enough above the highest recorded one that none can repeat.
- Receipts made before the journal exists are recorded in it once their stored bytes match. A file that does not match
  goes to Finance and is never made again.
- Before money moves again, Core compares payment accounts, receipt numbers, receipt files and payments with the
  journal and with Stripe. Each gap becomes a hold with a task for Finance.

##### Left to you, within limits

These points are open. Choose what is simplest, and keep the limit.

- What happens to an unfinished seal when its workspace closes. If the intent is in the journal, the conversation
  never returns to Support. If it is not, the seal is undone as usual, and the closed workspace shows the conversation
  to nobody.
- How long mail that matches a sealed conversation only by sender and subject waits, and whether sealing an already
  resolved conversation makes such mail wait too. It is never released to Support without a carer's decision.
- What a person is told when two seals claim the same reply. The answer must not hint that something is hidden.
- How a sealed case gets a new lead when its last one leaves or loses approval in ordinary work. No case is left with
  nobody who can open it, and no administrator learns from this that it exists. A care steward may learn of it, as
  after a lost database.
- What a restore does about a care reply that the journal knows and the database lost. The lead of that case learns of
  the loss, and nobody else does.

##### Watch for

- `private.mail_event_holds` already exists and logs warnings. Do not hold unsorted mail there.
- `listReceivedEmailAttachments` drops attachments that have no download link, and inbound mail stores only a count.
  Either one can make a lost file look like no file.
- Delivery tracking finds the organization through `public.email_send_logs`. Removing a row breaks late bounces and
  complaints.
- The mail gateway records a send before it calls the provider, so an email can be in flight when a seal begins.
- `/workflows` reads `support_inbound_routing_reviews` with the signed-in person's own rights. Move that read before
  you revoke it, or the page breaks. Turn sealing on only after no signed-in reader of that table or of
  `support_bulk_move_operations` is left.
- Postgres locks an existing child row before its trigger runs. If the seal locks the parent first, the two can
  deadlock.
- `public.audit_logs` has many writers and no triggers today, so a slow check there slows everything.
- Saving a new default SLA policy clears the old default first, in a step of its own
  (`support-hub/adapter/supabase.ts`), so a failed save can leave no default. Do both in one step.
- `platform.set_tenant_status` also changes a tenant's status. It must refuse during a restore.
- A Supabase restore does not keep the passwords of custom roles. Reset them, or the workers that finish seals and
  write the journal cannot sign in.
- Stripe does not resend an event it was already told we received, and an offline gift has no Stripe event at all.
- Stripe collects monthly gifts by itself, whatever state Core is in. Keeping recurring charges closed after a loss
  therefore takes a pause at Stripe.
- `private.receipt_sequence_monotonic` lets receipt numbers move by one step only, so today it also refuses the jump
  that a restore needs.
- `mission_control_attention_items` has a writer now: refunds and disputes add rows through triggers. Check whether a
  seal has to clean it. Any writer that can touch a Support conversation must respect hidden ones.

#### (4) The airlock for Support content `[M-AIRLOCK]` (Stage `2B-2`)

A message in Support may be a cry for help that nobody has read yet. The airlock keeps Support content away from
outside agents and the public API until a person has judged it safe to share.

- A person clears a conversation as a whole. A classifier may do it only if the owner chooses that (`FD-TRIAGE-01`)
  and it passes the `0/300` test in §8.2.
- Clearance covers the content that the person saw. A new, edited or deleted message, attachment or private note ends
  it, and so does a change to the subject. Ticket work such as status, assignment and labels does not. Anyone who may
  clear a conversation can also end its clearance at any moment.
- What leaves is exactly what was cleared. If an edit or a seal lands at the same moment, either it comes first and
  the read is refused, or the read comes first and is on record.
- Core records who received which version before any byte leaves.
- Outside readers never receive the names or descriptions of labels, because staff type them freely and can reveal
  something.
- If a conversation is sealed after it was shared, only the clients that received it are told to drop it, with no
  mention of care. The record says plainly that Core cannot take back what was already copied. No other client learns
  anything.

**Watch for**

- Core's Support adapter reads a conversation in pages and fetches attachments afterwards. A note or a seal can land
  between two pages.
- Test at the answer the outside client receives, not only inside Core. Use a sensitive subject, note and attachment,
  an edited message, a renamed label, and one client that had read the conversation beside one that had not.

### 3.6 Receipts, expenses, field accounts and the books

This section covers money after it has been given or spent. It gives people three things.

- **Easy expenses.** A staff member, missionary or volunteer photographs a receipt, checks what was read from it,
  submits the claim and can see where it stands. A missionary sees the balance of their own support.
- **One set of facts, whatever books an organization keeps.** Gifts, receipts, support balances and expenses work the
  same whether its accountant uses QuickBooks Online, Xero, Core's own books or something Core knows nothing about.
- **Complete nonprofit fund accounting inside Core, for those who want it.** A U.S. missions organization that sends
  money abroad can record, restrict, release, pay, reconcile, close and report in Core, and can leave with its books.

Payroll and banking stay outside. Core records them and never runs a payroll, moves money or holds funds (`BK-20`,
`FD-ACCT-04`).

**Books never block giving.** A donor can give, be refunded and get a receipt, and a missionary's balance updates,
even when the books are closed, held, broken or absent. Closing a period stops postings to that period and never stops
a donor. Nothing in giving, receipts, Field Accounts, the CRM or the portals may call, lock or wait for accounting
(`BK-27`, `BK-28`). A hidden dependency must fail a test, so the ordinary journeys also run with every permission on
accounting data removed (`BK-29`, `VAL-16e`).

#### (1) Receipt evidence `[M-R1]`

The donor's receipt, the staff view, the missionary's balance and the books must tell the same story about a gift,
including after a refund, a dispute or a correction. Core already records refunds, disputes and corrections as new
facts and never edits the old ones. Stage `0e` closes the gaps that remain (`VAL-00D`).

**What must be true**

- **A void reverses everything.** Voiding an imported gift reverses every line, fee cover included. Today it loses the
  balances the gift had before. The amount on a current receipt is what is still refundable, which is zero after a
  void.
- **Every posted entry names the gift line it belongs to,** so a partial refund or a correction reduces the right
  purpose by the right cents.
- **Every gift line and every later adjustment has one permanent record of when it happened economically, how that
  date was decided and what the donor was told.** Core keeps no such record yet. A gift is never re-dated. The record
  holds no accounting period, because a period exists only where there are books (`BK-28`).
- **A question about tax treatment never delays a missionary's credit.**
- **Receipts disclose what the law requires.** Intake records goods or services the donor received, a gift in kind, or
  an intangible religious benefit. One calculation of the deductible amount serves every path, and it never goes below
  zero. A gift in kind is described and given no dollar value by the charity. A receipt with nothing to disclose looks
  exactly as it does today.
- Posted facts are added and never changed, and only Core's own commands can write them.

**Build it only for a database with no real gifts,** which is what exists (`BD-02`). The change checks first, in a way
that no gift can slip past, and stops without altering anything if it finds a gift, refund, dispute or unresolved
payment. Clear or rebuild a deployed database that holds only test gifts beforehand. If real gifts ever come first,
the reference (Ref 8.8) shows a way to bring their receipts over.

**Watch for**

- **The receipt layout is chosen in one place.** Core's function `private.receipt_file_template` picks the layout, and
  today it looks only at the version of the receipt's facts. It must look at the facts themselves. Do not store a
  layout number beside the facts, because that would be a second rule.
- **Layout 2 is taken.** It is the layout for a receipt after a reversal. Disclosure layouts take the next free
  numbers. A void has no file.
- **Every caller of that function changes together:** creating the file record, admitting the file, claiming the
  render, the download view and receipt mail. Remove the old form of the function in the same change, so that a missed
  caller fails and does not go on with the old rule. PostgreSQL notices only when that caller next runs, and
  `private.gift_receipt_files_seed` turns its errors into warnings, so test each one. A missed caller leaves a
  finished receipt showing as still rendering for ever.
- **`public.posted_gifts` takes only amounts above zero,** so a gift in kind cannot be posted there without a value.
  Record it in a way that shows the donor no value and adds nothing to a missionary's balance (`ADR-0110`).

The wording of disclosures and of a restated receipt waits for the CPA before real receipts go out (`PB-1`, §9A). The
CPA also settles one more sentence. The law asks the acknowledgment of a gift of $250 or more to say whether the donor
received anything in return (IRC §170(f)(8)), and today's receipt does not.

#### (2) Field accounts and staff expenses (Stage 2A-1)

A **Field Account** shows a missionary's support for one assignment in one currency: what came in, what was assessed
or reserved, what was spent and what is left. It works in every books state and is built under Core's existing change
`add-field-account-operations`.

- **A support cycle collects, goes to Finance for review and then closes for good.** After that, only a new adjustment
  changes the picture. Closing a support cycle is not closing an accounting period, and neither waits for the other.
- **A Field Account balance is never calculated from the ledger** (`BK-26`), and the ledger never edits one.
- **An expense claim is confirmed by the person who makes it and approved by someone else** (`ADR-0102`, `BD-16`).
  Nobody approves their own claim, and a second login does not make a second person. A helper, or the sponsor of an
  agent that prepared the claim, does not approve it either. An agent may prepare and stage a claim (`UC14`).
- **A receipt is evidence and a reimbursement is a separate event.** An approved claim creates one amount owed. It
  counts as paid only when Finance records the actual payment. A downloaded export, a handoff or a matching bank line
  proves nothing by itself.
- **Reading receipts with AI is a convenience.** A tenant uses its own provider key (`ADR-0099`, `ADR-0240`). A key
  managed by Asym comes later (`PQ-11`). Only the receipt leaves Core, and only to an approved provider. The person
  confirms each field before it becomes part of the claim. A stored key can never be read back, and `AG-08` applies
  each time a credential is switched on or used, including after a restore. Claims work just as well with AI off, or
  after the key is revoked.
- **Receipt files are kept.** Core shows a file, or reads it with AI, only once it can check the file for safety, keep
  it and place a hold on it (`ADR-0099`). A request to dispose of one is refused with a reason, because disposal is
  Phase 29's work (`BD-12`). Claims typed in by hand do not wait for any of this.

#### (3) Books of record `[M-BOOKS]`

The **books of record** are the one authoritative set of accounting books for a Legal Entity. Each entity chooses
where they live. The choice changes who does the accounting and nothing else (`A1`, `BK-00`).

**The three states** (`BK-01`–`BK-05`)

- **Not managed in Core** is the default and a complete product. Core keeps no accounting record for such an entity:
  no chart, period, release or entry.
- **External** means one QuickBooks Online company or Xero organization holds the books, closes them and does the
  final reconciliation.
- **Native** means Core's own ledger is the books from an opening date (item (4)).

An entity is in exactly one state. **Shadow books** let an entity rehearse Native first. They are always labelled as a
rehearsal, never issue a statement, deliver anything or feed a balance, and never count as real coverage of a gift.
Former books stay readable and are never written again.

**Who owns what** (`BK-19`–`BK-25`)

- The books own periods, close, payables, statements, net-asset class and board designations. Giving owns Funds and
  what a donor restricted. Accounting Operations owns the date a fact is accounted for.
- The books refer to a person only by their CRM Party key, so erasing someone's personal data never changes a posted
  entry.
- A fiscal calendar is needed only for Native. Background accounting work touches only entities that have books or a
  rehearsal (`BK-30`).

**One release spine, two destinations** (`BK-10`–`BK-14`)

A **release** is Core's fixed accounting statement of one source fact, such as a gift, a refund or a payout. External
and Native use the same kind of release.

- External delivers each release in one way only: directly, or as an import package that staff load. Native posts it
  straight away as a balanced journal entry, with no delivery and no network call.
- Each real-world amount is booked at most once across all of an entity's real books. A correction joins one chain of
  corrections that cannot fork (`VAL-16b`, `VAL-16c`).
- Nothing changes a release afterwards. An External release balances for the entity, and a Native one balances in
  every Fund. Core refuses an External release that would need a balancing plug, a hidden provider default or the
  silent loss of a Fund.
- A release never falls back to a different destination.
- Entries that start in the books, such as accruals, are journal entries and not releases.
- Phase 20's Accounting Operations owns the spine, and Core's ledger uses it. The books register exists before the
  first External delivery, so every release says from the start which books and which writer it belongs to (`BD-32`,
  `BK-08`).
- _Example._ A 100.00 gift puts 60.00 in Fund A and 40.00 in Fund B. The processor keeps 3.00, which B bears, and pays
  out 97.00. Native books debit the bank 60.00 in A and 37.00 in B, debit the cost 3.00 in B, and credit revenue 60.00
  in A and 40.00 in B. Both Funds balance and neither owes the other.

**One writer per kind of fact** (`BK-15`–`BK-18`)

- For each kind of source fact, exactly one writer posts to the current books: Core, or a named outside process.
  Changing the writer never moves facts to other books and never splits one occurrence between two writers.
- A manual entry or import that books a source fact must name that fact, not only the file it came in. It then counts
  as the one booking, and a second arrival is refused. External keeps Core's accepted rules for changing writers
  (`ADR-0058`).

**Changing books** (`BK-06`–`BK-09`, `BK-36`–`BK-40`, `BK-43`)

- Only an approved, permanent record of the change moves an entity to other books. Billing, an outage, a lapsed
  connection, a rehearsal or a restore never does. Replacing one QuickBooks company with another is such a change, and
  reconnecting the same company is not.
- Books open in Native, and leave it, only on the first day of a fiscal period, by default of a fiscal year. History
  never forks.
- While a change is under way Core holds new releases, finishes the old work and gives every open item a named
  outcome. An item moves to the new books only when Core has proved that the old books never received it. An
  accountant's statement alone is not that proof, and a downloaded package may still be loaded one day.
- Work prepared for the old books is refused after the change. Later releases go to the current books with their true
  economic date. No existing record changes, and past periods stay with the books of their time.
- Four cases must come through without being split by date or booked twice (`BK-38`): a payout that spans the opening,
  a refund of an earlier gift, a gift staged before and approved after, and a correction of something the former books
  booked.
- **Entering External** goes forward only.
- **Entering Native** takes one of two paths (`BK-34`, `VAL-16d`). An entity with _existing books_ brings an opening
  package and has rehearsed at least one complete close against the outgoing books, with every difference explained.
  An entity _starting from nothing_ shows that Core holds no earlier gift, deposit, Field Account activity, release or
  change of books, and a person attests that there are no outside books, balances or obligations. Both practise on
  shadow books first, and both end in an opening signed by the entity's CPA and approved by Finance, a zero opening
  included.
- **An entity that has gifts in Core but never kept books** takes the first path. Its CPA prepares the opening, and it
  rehearses a close on shadow books alone, because there are no outgoing books to compare.
- **The first real entity on Native** also waits for the restore rehearsal in item (4.9). By default it follows one
  working External connection too, and the owner keeps or drops that condition when the first activation is scheduled
  (`FD-ACCT-05`).
- **An opening is never plugged** (`BK-35`). Missing evidence for a restriction stops the activation. A mid-year
  opening carries the balances on that date only (`BK-36`). Gifts recorded before it neither create the opening nor
  post again, no statement spans the earlier books, and the first year's flows say that they cover part of a year.
- **Leaving Native** needs a final close and a closing package that another installation can check (`BK-40`). Moving
  to External, each open item is carried once, and Native stays current until all of them can be. The accountant
  enters the opening in QuickBooks or Xero and attests that it ties before the change is approved, because Core posts
  no opening into an outside company. Coming back later is a new opening and a new book.
- Unpaid platform fees never stop recording or an orderly exit. A workspace with Native books can still close, and
  nothing here deletes books (`BK-42`, `FD-ACCT-10`).

**After a restore** (`BK-41`)

§3.5's rule applies: earlier books never come back as current. Changes of books and of writer are recorded in the
outside journal. If Core cannot tell which books are current, that entity's accounting waits until Finance confirms
them. A single missing or uncertain item holds only what depends on it.

One case is a trap of its own. A release or package from the lost interval may already be in QuickBooks or Xero
although the restored database knows nothing about it. After an unclean restore, every External release not confirmed
before the snapshot, and every new one, waits until Finance has recorded what the lost interval released. None of
these holds stops a gift, a receipt or a Field Account.

**Finance screens** (`BK-31`, `BK-32`, `BK-44`–`BK-51`)

- Finance works inside Mission Control and sees what the entity's state and their own permission allow.
- Every figure opens its sources and adds up to them. An unknown amount says that it is unknown and is never shown as
  zero.
- Every posting shows a preview, and stops if anything it relied on has changed.
- The same everyday journeys are tested in every books state (`BK-45`), and the screens meet Core's accessibility mark
  (`VAL-14`).

**Watch for**

- Whether a provider is connected is a condition, not a books state.
- Giving locks the Legal Entity's row in ordinary work. If accounting used that row as its own lock, books would block
  giving.

#### (4) Native fund accounting `[M-GL]`

These are Core's own double-entry books for a Legal Entity that chooses them. They are built in Stage `2A-2` under the
OpenSpec change `add-native-fund-accounting-ledger`. The rules below are accounting rules, grouped by what the
bookkeeper is doing. How the ledger is stored and enforced is yours to design. The organization's CPA has confirmed
the twelve accounting defaults in §9 (`PB-2`). Where §9 marks a point _Open_, each entity's own CPA settles it at the
opening, and sample entities use a sample policy.

**(4.1) What the books are for**

- **A finance team of one to five can run and defend a month and a year** (`GL-001`, `GL-070`). They can record fund
  activity, pay bills, reconcile, close, explain every balance, reproduce every statement they issued and leave with
  their books, without side spreadsheets.
- **Accrual U.S. GAAP for nonprofits** (`GL-002`, `GL-003`): FASB ASC 958 with ASU 2016-14 and ASU 2018-08, ASC 230
  for cash flows, and the IRS Form 990 instructions. The first release serves U.S. entities that keep their books in
  U.S. dollars.
- **Later work** (`GL-004`). Nothing here is built now. The reference (Ref 15.1) names what would call each item
  forward.
  - _Currency:_ exchange rates, exchange gains and losses, foreign-currency accounts (`FD-ACCT-01`).
  - _Statements and periods:_ cash-basis statements, direct-method cash flows, a different definition of cash, short
    fiscal years, a separate audit-adjustment period, report builders, and a mid-year opening that carries the year's
    activity.
  - _Payments and subledgers:_ check printing, bank payment files (`FD-ACCT-09`), customer invoices, a promises engine
    (Phase 16), multi-year outgoing grants, a fixed-asset subledger.
  - _Operations:_ live bank feeds, OFX and QFX files, scheduled entries, more than two approval steps, bill approvers
    outside finance, forecasts, bulk reclassification, payroll connections, effort reporting, finance roles limited to
    one Fund, and logins for outside reviewers.
  - _Compliance:_ workpapers for Forms 1099 and 990, foreign accounts, related parties and unrelated income, the IRS
    1099 upload file, Forms 8282, 1098-C and 1042-S, and the schedule of federal awards.
  - _Structures:_ endowments under UPMIFA, split-interest agreements, non-U.S. entities.
  - _Unattended posting by an agent_ (`FD-AUTH-03`). If it ever comes, it comes one routine kind at a time, for one
    entity and one agent grant. It never covers new vendors, payments out, policy, unclear matches, restriction
    judgments, close or reopen.
- **What Core never does** (`GL-005`): calculate or file payroll, issue cards, move money, file taxes, give tax or
  legal advice, keep consolidated books, import old desktop formats, show batches of personal card transactions, score
  donors' wealth, or keep a second audit ledger.

**(4.2) Recording**

- **One set of real books per Legal Entity at a time,** in one currency that never changes (`GL-006`). A book starts
  exactly once, from one balanced opening or a verified start from nothing (`GL-024`).
- **Accounts have a role** (`GL-007`). Postings, controls and statements find an account by its role, such as _cash_
  or _reimbursement payable_, and never by its number. The way an account is classified cannot change once it has been
  used. A retired account takes no new activity, but what was posted to it still settles and still appears in
  comparisons. Books never stop Giving from retiring a Fund, and a retired Fund still takes the source facts that
  Giving posts there.
- **Every line is a positive whole number of the currency's smallest unit, on one side, with a Fund and an account**
  (`GL-008`). Keep a foreign amount beside the entry in its own unit: a yen has no cents.
- **Every operating expense says whether it is program, management or fundraising,** or sits in a shared-cost pool
  that is emptied before the period closes. A line for activity abroad carries its Form 990 Schedule F region when it
  is posted, because a posted line cannot gain it later (`GL-009`, `GL-049`).
- **Every entry balances overall and within every Fund** (`GL-011`–`GL-013`). Equal and opposite errors in two Funds
  must fail even though the total balances.
- **A posted entry never changes.** Nothing can be added to it, edited or removed, and Core can prove that after a
  restore.
- **Posting the same thing twice does nothing the second time,** and the same request with different content is
  refused (`GL-015`, `GL-016`). Entry numbers may have gaps, and close never depends on them.
- **A gift reaches the books only through its release** (`GL-010`, `GL-087`–`GL-089`), line for line. The entry
  carries Giving's own Fund, gross amount and fee cover, and the fee is its own cost. A gift is revenue when Giving
  posts it. Banking it later moves cash and creates no revenue.
- **Each document posts once, and every subledger ties to its control account to the cent** (`GL-073`). Such a control
  account takes postings only from its subledger. Only an opening or a prior-period adjustment posts directly to net
  assets.
- **Payroll and other journals are imported from a balanced file** (`GL-075`, `GL-081`, `TS-10`). An unbalanced file
  is refused, and the same pay run under a second file name posts nothing. An accrual can be set to reverse on the
  first day of the next period.
- **Some kinds of fact wait for their owner** (`GL-090`, `GL-092`). The first release books gifts, refunds, disputes,
  processor settlement and payouts with their fees (`PW-01`), Field Account expenses, payroll and statements. Cash and
  check gifts with their deposits (`PW-02`, Phase 15), DAF grants, pledge and recurring feeds and paid events stay off
  until their owner ships them. Do not add a second way to post the same cash in the meantime, because someone would
  have to reconcile it away later.

**(4.3) Funds, restrictions and releases**

- **Giving owns Funds,** and the books only add what accounting needs (`GL-040`–`GL-042`). There is no Fund per
  missionary: a missionary's gift posts to a program Fund and names the support assignment. A gift line for a
  missionary names no Fund in Core, so Finance maps each missionary to a program Fund. Every activity and net-asset
  line is either _with_ or _without donor restrictions_.
- **Moving money between Funds never changes its restriction** (`GL-042`). Restricted money moves only to a Fund whose
  terms are equivalent, and the donor's terms go with it.
- **The donor's terms are recorded once for each distinct set of terms in a Fund** (`GL-043`). Core never invents
  them. If policy cannot tell what a gift's terms are, only that gift's accounting waits for a person. The gift, its
  receipt and the missionary's balance do not.
- **Nobody can spend more than a restriction holds** (`GL-043`). The one exception is a reduction that comes from
  Giving, such as a refund. It always posts, because it really happened, and Core flags the shortfall for correction
  before the close.
- **Restricted money is used first** when an expense meets a purpose that both kinds could pay for, unless the expense
  is directly attributable to another specific outside source (`GL-044`). An expense paid from another Fund of the
  entity still fulfils the restriction, and the release posts in the restricted Fund.
- **A release never exceeds what is left of its expense,** across every restriction that claims it (`GL-044`). A
  correction that lowers the expense always posts, and Core flags any excess. A release moves no cash and is not
  income.
- **When a restriction ends** (`GL-045`). Where terms combine a purpose and a time, wait for the last of them. A gift
  for a building or equipment is released when the asset is placed in service, unless the donor's terms say otherwise.
  Money to be kept for ever is never released.
- **Who releases.** A person posts every release that needs judgment. An agent may prepare only a release that rests
  on time passing alone, as a Tier 3 action (§3.4).
- **Several restrictions, one expense** (`GL-067`). The evidence decides. Where it does not, the restriction that
  expires first is met first.
- **Gifts restricted and spent in the same period** (`GL-046`). By default the books show the gift as restricted and
  then its release. An entity may present such gifts as unrestricted under a recorded policy that it applies
  consistently and discloses.
- **Board designations** stay inside net assets without donor restrictions and create neither income nor a release
  (`GL-047`). Core tests each one at close. A shortfall is disclosed and never stops the close.
- **Expenses reduce net assets without donor restrictions,** and investment costs are netted against investment return
  (`GL-048`).
- **One bank account may hold many Funds' money** (`GL-050`, `GL-051`, `GL-053`). Each Fund has a signed share, and
  the shares add up to the real account. A payment that really left the bank is always recorded, and a share it
  overdraws is flagged. Spending that is not allowed and has not happened yet is held. The processor's cost belongs to
  the Fund that bears it.
- **A loan between two Funds** exists only where someone authorized it (`GL-054`). Both sides show, and they cancel in
  the entity's totals.
- **Missionary support** (`GL-055`, `GL-056`, `GL-068`). Whether a gift toward a worker is the organization's own
  revenue, and whether it is restricted, follows the policy the entity's CPA approved for the terms the donor
  accepted. Giving records those terms when it accepts the gift, for every entity (`FD-ACCT-11`), because nobody can
  reconstruct them later. A Fund's settings never decide what a donor meant. A donor's preference alone restricts
  nothing. Core assumes no policy, so an entity records its own before its first missionary gift is classified.

**(4.4) Payouts and disputes**

- **A payout that names no gifts** is shared in proportion over the Funds with a positive, available balance
  (`GL-052`). When Core can prove that a payout swept everything, it moves the exact signed shares that remain. A
  provider debit that Core cannot tie to gifts is held unless a confirmed rule covers it.
  - _Example._ The processor holds Ministry +100.00, Relief +200.00 and Operating −8.70. A payout of 150.00 moves
    50.00, 100.00 and 0.00. The final payout of 141.30 sweeps the rest and moves 50.00, 100.00 and −8.70.
- **An open dispute** (`GL-052`, `PW-01`). The processor takes the money when a dispute opens and gives it back if the
  dispute is won, while Giving reverses the gift only if it is lost. Until then the amount is a receivable from the
  processor, in the gift's own Fund shares with fee cover included. It holds no cash, and revenue does not move. A
  loss clears it against the revenue reversal, and a win returns it. It ends at zero for each dispute and Fund. The
  dispute fee is a separate cost.

**(4.5) Paying out**

- **Bills** exist only in Native books (`GL-078`, `FD-ACCT-04`). A vendor is a CRM Party with a role. A bill below the
  entity's approval amount posts when an authorized person enters it. At or above that amount it waits for approval,
  and above a second amount a second person approves. Core refuses a repeated invoice number from the same vendor. AI
  may help read a bill, under the same rules as receipts.
- **Partial payments** (`GL-113`). A payment follows the lines the payer chose, and any rest is shared in proportion
  to what is unpaid. Voiding it restores each line exactly. Whenever Core splits an amount, the parts add up to the
  whole, and the same input always gives the same cents.
- **Foreign payees and grantees** (`GL-125`). The sanctions screening reference is recorded before approval. For a
  U.S.-dollar account held abroad, Core keeps the record of who could sign on it for five years.
- **Withholding** (`GL-078`, `GL-080`). Paying a vendor with no tax identifier on file, or with an open IRS B-Notice,
  needs a recorded decision. Core never withholds by itself. Where the entity did, the payment settles the bill at its
  full amount and the tax becomes a liability. The tax facts of a payment are fixed on the day it is paid, and Core
  never nets later events into a year's figures. Card payments are kept apart, because the card processor reports
  them.
- **Organization cards** have their own register, fed by the issuer's statement (`GL-079`, `FD-ACCT-07`). A charge
  waits in clearing until its expense is approved. The statement or the approval may arrive first, with the same
  result. At close each open item is settled on its own merits, and an unrelated charge and credit never cancel each
  other out.
- **Reimbursements** belong to Field Accounts (`GL-091`). An approved claim becomes one payable and never a second
  bill. The books never mark a person as paid. A Field Account deficit alone is not a debt the worker owes, and an
  assessment makes no entry without a recorded policy.
- **Shared costs** move only between functions within the same Fund (`GL-082`). A rerun after a correction posts only
  the difference, so any number of runs ends at the same shares as one.
- **Outgoing grants** are an expense and a payable once an unconditional promise has been communicated to the grantee
  (`GL-061`). Cash paid before the conditions are met or waived is an advance that can be recovered.
- **Promises to give** (`GL-058`, `GL-083`). Until Phase 16 ships its pledge record, Finance records an unconditional
  U.S.-dollar promise by hand under the CPA's policy. Giving books a payment on that promise as new revenue, so
  Finance moves it to the receivable with one entry that cites the payment. Core never guesses from the donor's name
  that a payment belongs to a promise. Cash given with a condition is a liability until the condition is met or
  waived. Whether to recognize a promise is always the books' decision and never Giving's.
- **The asset list and the annual budget post nothing** (`GL-084`). A budget is approved by a person, and each
  revision is kept with its date.

**Money sent abroad** (`GL-062`–`GL-065`, `GL-069`)

- The first release keeps U.S.-dollar books, with no exchange rates and no exchange gain or loss.
- _Example (`UC20`)._ The organization commits 1,000.00 USD to a partner in Japan. The bank debits 1,025.00, which
  settles the 1,000.00 and a 25.00 fee. The yen sent, received and returned are kept as evidence. When the bank later
  credits 65.79 for a partial return, that dollar amount counts. A partner's report does not settle who bore a missing
  amount. It stays unclassified until the agreement or the CPA says.
- **At activation.** An entity that has its own foreign-currency bank account, or owes or is owed foreign currency,
  cannot use Native books yet. A U.S.-dollar account held abroad is fine. The entity's CPA confirms that every
  operation, field offices included, works in U.S. dollars.
- **Afterwards.** An amount owed in another currency is held, and a grant or promise fixed in one is refused. A paid
  foreign invoice posts as a dollar bill for what the bank charged, plus any tax withheld, on the bank's own advice
  and with bank fees apart.
- **When statements are issued,** Finance attests that no foreign item affects them, or that together with other
  uncorrected differences the effect is immaterial, after any referral to the CPA that its policy requires.

**(4.6) Reconciling and closing**

- **Reconciliation is exact** (`GL-074`–`GL-077`). Core may propose a match. Nothing reconciles by probability, posts
  silently or is plugged. A finalized reconciliation protects its balance: a posting that would change it is refused
  until the reconciliation is reopened, and that is possible only while its period is not hard closed. Phase 20's
  `Bank Match` is a different feature and stays as it is.
- **Two kinds of close** (`GL-017`, `GL-018`). A _soft-closed_ period takes only reconciliation and adjusting entries,
  each with a reason, from people with that specific permission and with review. It issues nothing final. A
  _hard-closed_ period takes nothing.
- **Periods hard close in order, and only when nothing is missing** (`GL-020`). The close accounts for every source
  fact dated in the period or earlier. Each one is posted, moved to a named later period under the recorded correction
  policy, or excluded on evidence. Core refuses the close, and says why, unless all of the following hold:
  - every earlier period is closed and up to date
  - every subledger ties to its control account
  - no expense is unclassified and no cost pool is left open
  - no restriction is overspent, and no expense has more released against it than its amount
  - every release that is due is posted in this period or an earlier one, or a named person has recorded why not. A
    release is due once an expense in the period qualifies for it or its time has passed. Leaving it out would
    overstate restricted net assets
  - no balance remains from a dispute that has ended, and card clearing is at zero
  - every bank and card account is reconciled, as the next point requires, and board designations have been tested
  - a named person attests that the things Core cannot count are complete: pay runs, statements, what an outside
    writer keeps, and payments on promises
  - the entries that exist only in the books, and earlier closes and reopenings, are recorded in the outside journal
    (§3.5)
- **Month end and year end** (`GL-077`, `BD-31`). A month may close with an unreconciled statement only if someone
  other than the preparer accepts the exception. A year may not: every bank and card account must be explained to
  0.00, with card charges after the last statement accrued. The only way round that is an exception standard recorded
  by the entity's CPA, and by default there is none. So an entity that banks cash or check gifts cannot close a year
  in Native books until Phase 15 ships, unless its CPA has recorded one. Say so before it activates.
- **Closing and posting never both win on stale facts** (`GL-019`). Whichever commits second sees what the first one
  did. A limit on a balance is tested on the entry's own date and on every later date, so a back-dated entry cannot
  overspend. A fact that arrives after the close is a _late fact_, even if it was recorded earlier and only committed
  later (`BK-31`).
- **Year end needs no closing entries** (`GL-023`). It is derived, once every period of the year is hard closed and up
  to date.

**(4.7) Correcting**

- **A posted entry is corrected by a new one** (`GL-014`): an exact reversal, dated on or after the original, or a
  linked further entry. An entry that came from a gift or another source fact cannot be reversed by hand. A wrong
  source is corrected where it lives, for a gift in Giving, and a wrong mapping by a new release (`GL-087`, `BK-13`).
- **Reopening** (`GL-021`). A person with finance authority, and with a reason, may reopen a hard-closed period. It
  returns to soft-closed unless they are authorized to open it fully. No entry and no issued statement changes. That
  close and every later one become out of date until each is closed again in order.
- **Late facts** (`GL-022`, `BK-32`). A late fact posts only as the recorded correction policy allows, and never
  silently across a closed year. It keeps its true date, the date it was found and the date it was booked.
- **Errors in earlier years** (`GL-022`). An error in an earlier Native year is corrected in its own period, and its
  statements are reissued as restated, with the originals kept. An error from before the Native books adjusts the
  opening balance on its own line, and is neither activity nor cash flow. A person approves either one, and the
  accountant judges whether it is material. Where neither fits, statements wait for the CPA.

**(4.8) Reporting**

- **The statements** (`GL-110`–`GL-113`): Financial Position, Activities, Functional Expenses, Cash Flows by the
  indirect method, and roll-forwards of net assets, Funds and restrictions, with liquidity. They tie to each other to
  the cent. Cash given for long-lived assets or endowment is Financing, which is a rule and not a choice. A package
  for the board adds the budget and any notes a person has adopted, and is never an issued statement.
- **Issuing** (`GL-114`, `GL-115`). A statement is issued only from an up-to-date hard close with no open cost pool
  and no unsettled late fact. Everything else is a working report and says so. Core refuses a basis the books do not
  keep and never approximates it.
- **What counts as cash** (`GL-112`, `GL-114`). Core counts money at the processor, undeposited funds and payouts on
  their way as cash. If the entity's CPA does not accept that, Core issues neither Cash Flows nor a complete set for
  that entity.
- **No false label** (`GL-115`, `GL-118`). Statements without notes, or where consolidation would apply, are never
  called a complete GAAP set.
- **An issued statement never changes** (`GL-116`). It is recorded in the outside journal, its original file stays
  available, and Core can reproduce its figures exactly, even after accounts have been renamed.
- **One entity per statement** (`GL-117`, `GL-118`). A request that spans two entities' books is refused before either
  is read.
- **Compliance** (`GL-119`–`GL-126`). Core supplies evidence and exports, and filing stays outside. It ships a yearly
  export of vendor payment and tax facts for the tax preparer, which only a person may run, and exports for auditors
  that give the same result each time. Core has no service auditor's report, so auditors test the exports. Donor
  acknowledgments belong to Giving and Document Production, and the ledger never sets a receipt's value.

**(4.9) People, agents and proof**

- **One set of commands** (`GL-135`). People and agents use the same ones, and everything works with AI off. Every
  finance command, read, export and approval needs a current permission for that Legal Entity (`GL-025`,
  `GL-142`–`GL-146`). Without one there is no access, and removing it takes effect at once. Nobody is shown part of an
  entity's books, and books you may not see look the same as books that do not exist.
- **What only a person does** (`GL-136`–`GL-138`). People vote on approvals, confirm accounting policy, switch on a
  matching rule, adopt a budget or board designation, and resolve parked work. With fresh proof of identity they
  change payout accounts, domains, roles, finance permissions and what agents may do, and export personal or tax data
  in bulk. Five more actions also need a person with finance authority: changing books, replacing an External company,
  approving an opening, reopening a hard-closed period, and editing a vendor's bank or tax identity (`FD-AUTH-03`). An
  agent may prepare those five for a person, except the tax identity.
- **Two people where it matters** (`GL-139`–`GL-141`, `FD-ACCT-02`). An agent's work counts as its sponsor's, and an
  agent never votes.
  - _Group (a)_ needs two people: who writes an entry or bill and who approves it, who writes a bill and who records
    its payment, who handles a receivable and who writes it off, and who edits a restriction and who releases it.
  - _Group (b)_ needs two people: who handles cash and who reviews its reconciliation, who prepares a close, opening
    or statement and who accepts it, and who writes an allocation or matching rule and who approves it.
  - _A team of one or two_ may instead adopt, with its governing body, a monthly review by a named person who did not
    keep the books. While no review is overdue, group (b) relaxes at any amount, and group (a) up to the entity's
    high-risk amount.
  - _Never relaxed:_ confirming your own accounting policy, approving your own expense claim, approving a wider
    permission that you proposed, recording payment above the high-risk amount on a bill you wrote, and recording
    payment to a vendor whose bank or tax details you changed. For the last one, the named reviewer's signed approval
    of that exact change, given beforehand and used once, counts as the second person.
- **An explanation cites its figures** (`GL-147`). The server fills in each number from a cited figure, and a model
  never writes one.
- **An agent's judgment never moves money** (`GL-153`, `GL-154`). In the first release no agent posts to the books
  without a person. Every field it fills says whether it came from the source, a rule or a judgment. Only a person
  confirms a judgment, and an amount that rests on one stays in the draft. Text inside a document is never an
  instruction.
- **What an agent may do in the books** (`GL-138`, `GL-154`). A person can do each of these with AI off.
  - _Read and draft (Tier 1):_ read working reports and what still blocks a close, explain a figure, preview a
    release, draft entries, bills and matching rules, propose bank matches, and list vendors with no Form W-9 on file.
    It never sees a tax identifier.
  - _Change directly (Tier 2):_ import a bank statement, attach evidence, send a bill for approval, and match a bank
    line where the source or a confirmed rule decides the match.
  - _Prepare for a person (Tier 3):_ everything else that posts, closes or changes how the books are set up. That
    covers manual, accrual and reversing entries, bills and recorded payments, payroll imports, shared-cost runs,
    transfers between Funds, releases that rest on time alone, External releases, finalizing a reconciliation, closing
    a period, and issuing a statement. In this release that person is always needed, so the Tier 3 opt-in of §3.4(5)
    does not apply to the books.
  - _Never:_ set a donor's terms, post a release that needs judgment, adjust a prior period, or make the foreign-item
    attestation. These join the list for people above.
- **Care stays hidden** (`GL-148`–`GL-150`). A payment that care funds carries no care marker and no link back to
  care, and is worded and handled like comparable confidential payments. Only the sealed care side may note which
  payment it was.
- **Outside reviewers** (`GL-151`, `GL-152`, `FD-ACCT-08`). Auditors, treasurers and outside accountants work from
  exports until Phase 12 has a group with no staff permissions.
- **Merging two CRM records** never touches posted entries and never waits for the ledger (`GL-026`, `GL-093`).
- **A restore brings the books back whole** (`GL-155`–`GL-164`). Posted entries, closes, statements, openings and
  changes of books survive. Whatever exists only in the books is also recorded in the outside journal. Before restored
  books accept a posting, Core checks every entry against its source or that record, and every close and issued
  statement against that record. It also shows that closed periods still refuse postings. If something is missing, or
  an open period was caught mid-work, that entity's Native accounting waits for Finance and nothing else does. A gap
  in shadow books stops only the rehearsal. Restoring one tenant never disturbs another.
- **The restore is rehearsed** (`VAL-16f`, `BK-33`, `GL-181`) in a test environment, both with the source database
  intact and with it lost, and again on the production configuration before the first real entity (`PQ-06`). The same
  holds for a self-hosted installation, whose operator runs it (`FD-ACCT-06`).
- **Each control and its audit record commit together, and books are kept when an organization leaves** (`GL-165`,
  `GL-166`, `FD-ACCT-10`).

**How you know it works** (`GL-167`–`GL-180`)

- Every rule here has a test that fails without it, and the database itself refuses an unbalanced or altered entry.
- Tests race the actions that compete, in both orders: a posting against a close, a release against a transfer, two
  releases against one expense, an import against a release, and approving a change of books against abandoning it
  (`GL-179`).
- With books not managed in Core, the everyday journeys pass with no permission on any ledger object, and a hidden
  dependency planted on purpose is caught (`GL-178`).
- **Reference books** (`GL-180`, `VAL-16c`). One sample U.S. missions entity runs an opening, three closed months and
  a year-end rollover. It covers processor-funded giving, reconciliations, payroll, accruals, an assessment month, a
  Field Account in deficit and the `UC20` wire. The expected results are worked out independently of the posting code,
  are never changed to fit it, and match to the cent. The CPA's own set is checked before a real entity relies on the
  books (§9A).

**Watch for**

- PostgreSQL can skip ordinary triggers and foreign keys while it loads a backup, so triggers alone do not protect
  posted entries during a restore. Check the entries afterwards.
- Sequence order is not commit order. A gift with a lower number can commit after the close has counted. Catching up
  by "everything above the last number" would lose it for ever.
- A long-lived database snapshot, such as `REPEATABLE READ`, lets a posting or a close decide on facts that have
  already changed.
- Core can prove that two logins differ, not that two people do. Two logins that are not linked to the same Party look
  like two people (`SR-16`).
- Core's check on command entry points expects a person's command to open with the existing
  `tenant_guard.begin_human_command`. Finance commands follow it (`FD-ACCT-13`).

### 3.7 Outbound mail and onboarding

#### (1) Consent at the moment of sending (Stage 1B)

Someone who opts out of a kind of mail stops receiving it at once, whatever was decided earlier. Every send checks
consent and suppression as they stand at that moment. An earlier decision is kept as evidence and is never permission
to send (`ADR-0220`, `VAL-18c`).

- When a message goes to an address and not to one known donor, Core checks consent for every donor at that address.
  No caller can turn that off.
- The purpose of a message decides once whether it is transactional or marketing. That type stays the same through the
  consent check, a refusal, delivery and the stored record.
- Withdrawing from one list or purpose stops that list or purpose for that person until they deliberately rejoin. It
  changes nothing else.
- Newsletters, and the email that asks a guest to confirm, pass the same checks as all other mail (`BD-13`).
- A visitor can sign up for a newsletter without an account. The signup belongs to the verified site, the newsletter
  and the visitor's own action, and nobody is subscribed until they have shown that the mailbox is theirs.

**Watch for**

- The mail gateway calls every message transactional today, in several places, so marketing consent is never applied
  to mail that goes through it. The SQL that records a send also assumes it.
- Checking every donor at an address is something a caller has to ask for today. Make it the rule.
- `WP5` moved the lookup of a donor's address to the Party's account link, and a later release drops the old column.
  Check that the lookup still works that way before you rely on it (§6.0).

#### (2) Support replies (Stage 2B-2)

A person who writes to Support gets each reply once, in the same conversation, from the organization's own address. A
retry never sends it again.

- A reviewed reply is recorded before anything is sent. The same request with changed text or recipients is refused. A
  deliberate new reply is always possible.
- Each recipient's copy has its own permission, consent check and history. Someone Core does not know can still be
  answered.
- Background jobs, their results and their errors carry ids only, never message text or addresses. A test plants a
  marker and searches for it.
- One tenant's volume cannot starve another. Each tenant gets a fair share, under a ceiling for the shared provider
  account.
- **When a conversation is sealed**, its replies disappear from the mail gateway and none can start. A reply already
  on its way is recorded as what really happened. Whatever stores replies is covered by the seal like any other place
  (`[M-SEAL]`).
- **Replies to one person** can ship first. Replies to a group with visible To and Cc need more:
  - The group gets one real message, not a private copy each, and the record states the true number of recipients.
  - A bounce or complaint suppresses the member it clearly names. If the provider names nobody, it is held for a
    person.
  - In a sealed conversation the same protection works, from care's private record.
  - Threading is checked in real mail clients (`TS-07`).

**Watch for**

- Core stores an invented `Message-ID` and empty reply headers for Support replies today. Store the ones actually
  sent, or threads break in the recipient's mail client.
- Replies come from the organization's own verified domain (`ADR-0244`, and the `ADR-0029` on tenant-owned Resend).
  The address in the code today is Asym's.
- Core records one recipient for every send, and skips suppression when a record has more than one.
- Inbound mail processing has one global rate limit for all tenants today.

#### (3) Onboarding (`UC17`)

An organization is onboarded when three things are true:

- Its records have moved in and the control totals agree, with AI off.
- Someone at the organization has set up its guardrails and confirmed them (`AG-10`).
- A test shows that changing or retiring a guardrail stops its effect on agent work at once.

Authority comes only from what a person granted. Core never infers it from activity, written procedures or an
assessment. People report their own availability and need give no reason.

## 4. What has been verified so far

Nothing in this plan has been built, migrated or load-tested. Fourteen small research proofs were run locally
(`EMP-01`–`EMP-14`, listed in Ref 14.6 of the reference). They informed the design and prove nothing about the
finished product. Every check in §8.2 is still to be run.

## 5. Changes to accepted Core text (`A1` to `A10`)

This plan contradicts a few things Core's accepted ADRs and OpenSpec specs say today. The owner has
approved all of these changes for the build. Each one takes effect when it is written into the text it changes, in the
pull request that first needs it, so that the code and the accepted text never disagree. Until then the accepted text
stands. Everything an entry does not mention stays as it is.

- **`A1` Native books** (`ADR-0246`, `add-native-fund-accounting-ledger`).
  - _Today_ Core's text assumes that an entity's books, period close and final bank reconciliation always live in
    QuickBooks Online or Xero.
  - _It will say_ that each Legal Entity is in one of the three states of §3.6(3). Native books are for U.S. entities
    in U.S. dollars in this release (`GL-003`). For External books every accepted sentence holds as written. For
    Native books Core's ledger has that authority, and restating an earlier year is allowed there under `GL-022`. For
    an entity whose books Core does not manage, Core claims nothing. Outside Native books Core is still no general
    ledger, close system or payables ledger.
  - _Added for Native books only:_ promises to give recorded as a finance event and never on the pledge (`GL-058`,
    `GL-083`), bank reconciliation (`GL-076`), a card register (`GL-079`) and payables (`GL-078`). Posted entries join
    the records that erasure leaves in place, because they name people only by Party key (`FD-ACCT-10`).
  - _Why:_ small missions organizations need real fund accounting without paying for and reconciling a second system.
  - _Watch for:_ Core's accounting text repeats the old assumption in many places, so search for it instead of
    trusting a list.
- **`A2` The agent lane** (`ADR-0238`, `ADR-0240`).
  - _Today_ the text gives agents the same policies and commands as people, and does not say how an agent's identity
    reaches the database.
  - _It will say_ that an agent has its own identity and database role, that its tenant comes from a claim Core's
    server wrote and never from a request header, and that it reads through a limited set of readers, each proved to
    return no more than its sponsor could see. The human-only list is permanent. Member care content never leaves Core
    for an AI provider, where `ADR-0240` allows it to a provider that retains nothing. The text also takes the right
    OAuth references, `RFC 9470` and `RFC 8693`.
  - _Why:_ a separate identity can be limited and stopped without touching the person it works for.
- **`A3` Sealed care** (`platform-boundaries`, `ADR-0221`, Phases 11, 12 and 26). The reason for each point is the
  same: nobody outside care may learn that a care record exists.
  1. Sealed care tasks leave the shared task list.
  2. General custom fields on a person get no care tier.
  3. Care events stay private, and the general CRM relationship page (`crm_relationships_page`) no longer reads care
     or shows "From Member Care".
  4. For now, everyone who holds `care.access` sees every care record that is not limited to named participants or to
     its author. There is no separate caseload record.
  5. Existing pastoral and crisis notes keep today's reader rule, and private notes stay with their author. In both
     cases the reader must also be a currently approved carer (§3.5(1)).
  6. Phase 12's rule for approving care access (`AL-2899`) stays as accepted.
  7. Accepted text gives Support staff a neutral notice when a conversation is handed to care. Only the person who
     started the handoff will get it, because a notice to everyone would mark every sealed case (`BD-11`). For that
     reason there is no `A9`, which would have sent one to all staff.
- **`A4` Commands an agent may be given** (`ADR-0224`, `ADR-0238`, `ADR-0240`, `identity-and-access`).
  - _Today_ every protected command begins by proving that a person is acting.
  - _It will say_ that a named set of commands also admits an agent acting for one person, under the rules of §3.4,
    and that each new kind of work opened to agents is recorded here. Three points are easy to miss. Two people are
    needed strictly above the threshold, not at it. Separation of duties is between people and not between logins. A
    check that a tenant has switched off for its staff never lowers what an agent needs.
  - _Also:_ a donor may read their own receipts without choosing a Legal Entity, with the owner worked out by the
    server. Mission Control and exports still require one. A person confirms every expense claim, so `ADR-0102` wins
    over `ADR-0240` there (`FD-EXP-01`).
  - _Why:_ people and agents then share one set of commands and one set of checks.
- **`A5` Other sectors** (`platform-product-intent`). Core is limited to Christian missions sending organizations. The
  _Mission And Scope_ and _Non-Goals_ sections change only when the first module for another sector is commissioned
  (Stage `3`). Nothing in this build needs it.
- **`A6` Partner participation** (`UC09`, `UC20`). When partner sharing is commissioned (Stage `3`), a partner's
  representative gets a limited grant that can be revoked, and a way to correct or withdraw a report. `ADR-IM-011`
  stays as it is: imports are mapped by rule and no data leaves Asym.
- **`A7a` Which Legal Entities a person may act for** (Phase 12, Phase 21). Phase 12 asks for one authorization
  counter for the whole tenant and a hashed summary of each person's scope before any entity scope exists. Core will
  instead record which entities each staff assignment may reach, with a revision number on the membership that rises
  when that changes. A tenant with exactly one entity gives it to its staff automatically. _Why:_ it gives the same
  protection, is far simpler, and is all that Field Accounts and agents need.
- **`A7b` Stopping an agent's grant** (Phase 12). The same tenant-wide counter would let one donor claiming an account
  abort every agent's work in that tenant. Core will instead lock only the grant and its sponsor, with separate
  commands, for people only, to create, widen, pause and revoke a grant. Tests that race each of these against an
  agent's work show that this is safe.
- **`A8` Eve access** (`ADR-0241`). The accepted text stays: Eve is for Asym's own platform operators only. Core
  already took `eve.manage` away from tenant administrators, and Stage `0c` proves that no other path is open. Any
  exception would need its own change to that ADR.
- **`A10` The ontology beside the CRM's list** (`ADR-0001`). Today the CRM's seventeen concept ids may grow only
  together with a database enum. That rule will bind the CRM's own list only, so the ontology can name other things
  without adding enum values (`OT-01`, `BK-00`). It lands with the ontology package, before any other concept is
  registered.

## 6. Stages

A stage is a piece of working product, not a work order. _Builds on_ names what must exist before the stage can work
from end to end. You may start earlier and stub what is missing. Split and combine the work as you see fit.

Before real data exists, undo a mistake by reverting it or rebuilding the database. After that, go forward with a
migration that repairs it, and use a switch to turn a feature off. A security or privacy protection is never rolled
back.

### Where to start

This order puts shared foundations and the riskiest unknowns first and then delivers one usable slice at a time.
Change it when you have a reason.

1. **Ground and unknowns.** Check the ground (§6.0), and do Stage 0, the restore fences (Slim `PR #1`) and the
   ontology package (`PR ONTO-0`). At the same time, settle four questions with throwaway experiments, because a "no"
   changes a design:
   - Does the hosted platform accept a token with an agent's own database role (`TS-03`)?
   - Can a browser upload straight to private storage with a right that only lets it add a file (`VAL-00C`)?
   - Does storage with Object Lock let exactly one of two racing writers create an object (`TS-01`)?
   - Do posted entries in PostgreSQL 17 stay unchanged and provable through a restore (`GL-174`)?
2. **Shared foundations.** Entity scope (Phase 12), the AI switch (`PR AI-0`), the private file store and the outside
   journal.
3. **First usable slices, side by side.** _People:_ the missionary workspace (Stage `1B`) and native care (Stage
   `1A-α`). _Agents:_ the first agent work from end to end (Stage `2B-1`). _Money:_ field accounts and expenses (Stage
   `2A-1`), and the release path that QuickBooks, Xero and Core's own books share (the first three items of Stage
   `2A-2`).
4. **The hard middle.** The sealed handoff (Stage `1A-β`), the Support gateway (Stage `2B-2`), financial restore
   (`FRC`) and native books (Stage `2A-2`).
5. **Completing it.** Care files, crisis records and stewardship (Stage `1A-γ`), exit and recovery (Stage `2B-3`), and
   agents in every domain (Stage `2B-5`).
6. **Build Acceptance** (`VAL-21`).
7. **Asym's own billing** (Stage `2B-4a`), then the first paid pilot (Stage `2B-4b`) once §9A allows it.

_Watch for:_ the native books are the longest chain, and they are finished only when they survive a restore, which
needs financial restore and the outside journal. Prove restores on containers (`TS-05`). None of this waits for
`WP10`, whose hosted recovery is for live use (§9A). If you need a piece of it, such as the scheduled copy of stored
files, build that piece.

Several agents can work at once. Keep them on different tracks, because the tracks touch different parts of Core.

### Stage index

_New_ means that the OpenSpec change did not exist on `develop` on 22 December 2026, so create it.

| Stage                                                            | What it delivers                                                                               | Builds on                                                                                            | OpenSpec change                                                    |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| **Check the ground** (Gate 0A)                                   | Confidence that the predecessor's work is there and behaves as assumed                         | Nothing                                                                                              | `build-crm-cms-database-foundation`, `adopt-tenant-owned-domains`  |
| **Stage 0**                                                      | Licence inventory, Eve closed to tenants, private media checked, receipts whose evidence holds | `0d`: `WP4b`. `0e`: `WP8b`, `WP8c`                                                                   | `reconcile-eve-access` (new) for Eve, focused changes for the rest |
| **Restore fences** (Slim `PR #1`)                                | A restored tenant stays closed until people reopen it                                          | `WP2`, `N6`                                                                                          | `add-tenant-restore-fences` (new)                                  |
| **Outside journal** (WORM)                                       | A write-once record that survives the loss of the database                                     | Restore fences                                                                                       | `add-outside-snapshot-journal` (new)                               |
| **Ontology package** (`PR ONTO-0`)                               | The shared vocabulary, with its first concepts                                                 | Nothing                                                                                              | `add-missionary-workspace-depth`                                   |
| **AI switch** (`PR AI-0`)                                        | An organization turns AI on or off in one place                                                | Restore fences, `N6`                                                                                 | `add-agent-runtime-and-mcp` (new)                                  |
| **Entity scope** (Phase 12)                                      | Finance rights for one Legal Entity at a time                                                  | Restore fences, `WP2`, `WP3a`, `N6`                                                                  | `add-phase-12-entity-scope-substrate` (new)                        |
| **Private file store** (Track 0 of Phase 29)                     | One safe place for care files, expense receipts, resources and imports                         | `0d`, `WP4b`                                                                                         | `add-files-documents`                                              |
| **Stage `1A-α`**                                                 | Member care in Core                                                                            | Restore fences, private file store, `0d`, `WP4b`, `WP5`, `WP14`, `N6`                                | `add-member-care-and-crisis-ops` (new), `add-files-documents`      |
| **Stage `1B`**                                                   | The missionary workspace, newsletters included                                                 | `0d`, `WP4b`, `WP5`, `WP7`, `WP8b-3`, `WP14`, `N6`. Files: private file store                        | `add-missionary-workspace-depth`                                   |
| **Stage `2B-1`**                                                 | The shared commands, the way in for agents, and the first agent work                           | Restore fences, entity scope, AI switch, ontology package. Card change: `WP12`. Refund: `WP8c`, `0e` | `add-agent-runtime-and-mcp`                                        |
| **Stage `2A-1`**                                                 | Field accounts, expenses and in-app AI                                                         | Entity scope, `0e`, `WP8b`, `WP8c`, `WP12`, AI switch. Receipt files: private file store             | `add-field-account-operations`                                     |
| **Shared release path** (Phase 20, items 1 to 3 of Stage `2A-2`) | One release path, the choice of books, QuickBooks Online and Xero                              | Entity scope, `0e`                                                                                   | `add-accounting-exports-reconciliation`                            |
| **Stage `1A-β`**                                                 | The sealed handoff from Support to care                                                        | `1A-α`, outside journal, `WP8b-3`                                                                    | `add-member-care-and-crisis-ops`                                   |
| **Care files**                                                   | Carers attach private files                                                                    | `1A-α`, the upload path of `1A-β`                                                                    | `add-files-documents` and the care change                          |
| **Stage `2B-2`**                                                 | Support replies by email, and the airlock that lets agents read what a person has cleared      | `2B-1`, `1B`, `WP8b-3`. Care replies: `1A-β`                                                         | `add-support-hub-conversation-management`                          |
| **Financial restore** (`FRC`)                                    | Books and receipts come back whole                                                             | Restore fences, outside journal, `0e`                                                                | `add-outside-snapshot-journal`                                     |
| **Stage `2A-2`**                                                 | Books of record, and optional native fund accounting                                           | Shared release path. To survive a restore: `FRC`. Agents in the books: `2B-1`                        | `add-native-fund-accounting-ledger` (new)                          |
| **Stage `1A-γ`**                                                 | Crisis records, restricted ministries, records stewardship                                     | `1A-α`. Crisis records: care files. Restricted ministries: `WP5`, `WP14`. Stewardship: `1A-β`        | `add-member-care-and-crisis-ops`                                   |
| **Stage `2B-3`**                                                 | Exit, recovery and self-hosting (`E1`–`E5`)                                                    | Each track names its own                                                                             | `add-commercial-production-readiness` (new)                        |
| **Stage `2B-5`**                                                 | Agents in every domain                                                                         | `2B-1`, and the human commands of each domain                                                        | `add-agent-runtime-and-mcp`                                        |
| **Build Acceptance**                                             | Everything in §1 working together                                                              | Everything above, and `PW-01`                                                                        | None                                                               |
| **Stage `2B-4a`**                                                | Asym's own billing                                                                             | Build Acceptance, `WP12`                                                                             | `add-commercial-production-readiness`                              |
| **Stage `2B-4b`**                                                | The first paid pilot (live use)                                                                | `2B-4a`, §9A                                                                                         | The same                                                           |
| **Stage 3**                                                      | Roadmap                                                                                        | A trigger                                                                                            | `add-governed-sms-channel` and others                              |

**The predecessor's packages that this plan names:** `WP2` membership as the only authority, `WP3a` tenants and Legal
Entities, `WP4b` server access, `WP5` identity, `WP7` publishing and the public site, `WP8b` and `WP8c` gifts and
receipts, `WP8b-3` mail and Support storage, `WP10` operations and point-in-time recovery, `WP12` recurring giving,
`WP14` restricted workers. `N6` belongs to `adopt-tenant-owned-domains`.

### 6.0 Gate 0A: check the ground first

This plan builds on work that was still being merged when it was written (§2). Before you build on a piece of it,
confirm that it is on `develop` and behaves as this plan assumes. You need only the pieces your next step uses. You do
not wait for the whole predecessor program.

**Trust Core for facts and this plan for intent.** Files, functions and names will have moved. When they have, follow
the code. When Core turns out to work differently from what §3 assumes, change the design and keep the property §3
asks for.

**List readers and writers from the database, not from this plan.** Include the bodies of functions, because many
reads and writes are visible only there. A list copied from here will be out of date, and one missed reader is enough
to leak a sealed case or a gift.

These assumptions are worth checking, because a protection rests on each.

- The migrations replay cleanly on an empty PostgreSQL 17 database, as a superuser and as the ordinary role CI uses.
- Every path that can change approval policies, memberships, staff invitations or care tables is known.
- Every reader that tests only for the member care role, storage policies included, is known. Stage `1A-α` must add
  its stronger check to each (§3.5(1)).
- Every Eve command, read, policy, launch helper and caller is known (`A8`). Searching for the old `eve.manage`
  capability misses many of them.
- `withPlatformOperation` honours `freshProof`. When this was written it accepted the option and ignored it. Stage
  `0d` repairs that.
- Mail consent finds a donor's address through the person's account link (§3.7(1)), and recurring giving (`WP12`)
  offers what `UC12` needs (`PW-03`).
- Any old Support attachments whose files were never kept are counted, because a seal has to deal with them.

_Watch for._

- Three CI checks on migrations are easy to trip over. A migration that drops, renames, retypes or revokes something
  needs a header that explains it. Rollback files must respect who owns each function. A replay as a non-superuser
  refuses a change to a function made by any role but its owner.
- A new migration's id must sort after the newest one on `develop` when yours merges, so also after those of changes
  ahead of it in the merge queue. A unit test compares it with `develop` only. Choose the id last, just before you queue.
- Core's `livemode = false` guard stays on for the whole build. No step of this plan moves real money.
- Whether a deployed database matches the code is a production question (§9A).

### Stage 0

This stage closes known gaps in what Core already has. It has five separate parts, and none waits for another.

#### `0a` License hygiene (`R4`)

_What people get._ An honest list of the third-party UI code in Core with the notices each license requires, so that
the owner and counsel can decide what Core may claim.

_Done when_ `VAL-00B` passes: the inventory and the notices match the exact commit they ship with.

_Watch for._ Some UI files come from paid or unclear sources (`FD-LIC-01`). Until counsel has answered, nothing in
Core says that it can be freely forked.

#### `0b` and `0c` Eve stays inside Asym (`ADR-0241`, `[M-SHELL]`)

_What people get._ Eve is Asym's internal operator tool, with broad reach. Tenants get certainty that none of their
people, or anyone with a stolen tenant login, can reach it.

_Done when._

- A tenant administrator, an operator without an assignment and an operator without MFA are refused on every Eve route
  and every Eve database command, with nothing changed (`A8`).
- A build for tenants contains no Eve code and answers no Eve route. A build for operators serves Eve, on the
  operations host only (`BD-05`).

_Watch for._ `CORE_EVE_BUILD_MODE` only chooses how Eve is packaged. It protects nothing.

#### `0d` Media and donation reads (`T01`, `T02`)

_What people get._ Private media and donation data can be read only by the people entitled to them.

_Done when_ `VAL-00A-S0` passes: tests show that Core's own repair (`WP4b`) closed both gaps, and
`withPlatformOperation` enforces `freshProof` with a test that fails without it.

#### `0e` Receipt evidence (`[M-R1]`, `BD-02`)

_What people get._ A donor's receipt always agrees with the gift, through every refund and correction, and says what
the donor received in return. Accounting later gets one unchangeable fact for each gift line and each correction.

_Builds on_ Core's posted gifts and corrections (`WP8b`, `WP8c`).

_Done when_ `VAL-00D` passes.

- The migration replays on an empty database. On a database that already holds a gift, a refund, a dispute or an
  unresolved payment case, it stops before it changes anything.
- Every screen, receipt and reader agrees with the receipt's facts, line by line. A `$100` gift with `$10` of fee
  cover, less a `$55` refund, reads `$50` and `$5`. A correction of the total to `$80` then reads `$75`, `$5` and
  `$80`. A correction of the fund or designation keeps the missionary.
- A void reverses every line, fee cover included, and creates no receipt file.
- A receipt with something to disclose has its disclosure file as soon as it is issued, before anyone claims it. This
  holds for an original, a catch-up receipt, a correction, a partial refund and a dispute. Its mail goes once.
- Files already issued stay the same byte for byte. A reissue keeps its number and its disclosure and has no
  accounting effect.
- A two-line gift yields two accounting facts, and a correction adds one without changing them. Refunds, disputes and
  resolved payment cases create no duplicates.

_Watch for._ The build has no real gifts, so this stage has no backfill. Deployed databases that hold only test gifts
are cleared or rebuilt first. Check from the payment records that the gifts really are tests before you clear
anything. If real gifts ever exist before this lands, the reference (Ref 8.8) shows a way to keep them.

### Stage 1A: member care, sealed care and its files

This stage gives missionaries and the people who care for them a place for confidential records. It is Phase 38
(`add-member-care-and-crisis-ops`). Each part is useful alone. The care coordination recipes (`CARE-01`–`CARE-08`,
`GEN-18`, `WS-23`) stay with Phase 34, and care by people never waits for them.

If something goes wrong after real records exist, switch off the care screens and the handoff. The private
compartment, the hiding of sealed threads and the separate care shell stay on.

#### Shared foundations

Several stages rest on these six pieces. Build them early.

- **Restore fences (Slim `PR #1`, `[M-RESTORE]`).** While a tenant is being restored, nothing can change it or act in
  it. _Done when,_ under a restore, Core refuses every change of tenant status, even to the status the tenant already
  has. A status change that started first completes, and the restore keeps a closed tenant closed. Trap:
  `platform.set_tenant_status` already carries checks from other work, and each piece that changes it must keep them.
  Second trap: not every command opens with `tenant_guard.begin_human_command`. A donor's stop of a monthly gift opens
  with `tenant_guard.begin_donor_stop_command`, which also accepts a suspended tenant, so the fence must cover it too.
- **The outside journal (`[M-WORM]`).** An append-only record outside the database, so that a restore cannot undo a
  closure, a revocation or a seal. Tenant closure is its first writer. _Done when_ the chosen storage passes its proof
  (`FD-WORM-01`), the worker that writes to it has no access to Core's tables (`TS-04`), nothing is lost through a
  crash or a storage outage, and a closed tenant is still closed after its database is lost and restored.
- **Financial Restore Continuity (`FRC`).** After a restore, receipts, payment accounts and donors' stops are still
  right. Member care does not depend on it. _Done when_ `financial-pitr` passes. Payments that Stripe already reported
  are recovered. A missing original becomes a task for Finance, never a new file. A revoked account link and a donor's
  stopped gift stay in force, even if the database was lost before the journal confirmed them. AI stays paused until a
  person ends the pause (`AG-08`).
- **The ontology package (`PR ONTO-0`, §3.1).** _Done when_ the CRM's seventeen concepts live in it with every
  existing import still working, the package's own checks pass for those seventeen (`OT-10`), and `A10` is in Core's
  text. No stage registers a concept before that.
- **The tenant's AI switch (`PR AI-0`, `AG-08`).** _Done when_ an administrator can turn AI off and every human
  journey still works (`AO-1`). No AI feature ships before it.
- **A private file store** (Track 0 of `add-files-documents`), for care files, expense receipts, resources and
  imports. _Done when_ a file has no public address, the reader's right is checked on every request, and one kind of
  file gives no access to another. Care adds its own stricter rules on top (§3.5(1)).

The first of these pieces that adds a private database schema also adds the CI check that nobody unexpected can reach
one.

#### Stage 1A-α: native care

_What people get._ Named carers keep notes, goals and follow-up for a missionary or family, in care pages separate
from the rest of Mission Control. Other staff, tenant administrators included, cannot see them. In an emergency, an
authorized person can open one person's record for a short time, and the carers are told at once. Care files have
their place in the private file store, for download only. Files start to arrive with the next two parts.

_Builds on_ the restore fences, the private file store, `WP4b`, `WP5`, `WP14`, `N6`, `0d` and `A3`.

_Done when._

- `VAL-00A-S1` and `VAL-00E-S1A` pass: every property of §3.5(1) and (2) holds, with zero failures.
- Existing care records have moved into the private compartment and none is lost, including one written by the old
  version of the app while the new one was being deployed.
- A carer without a current approval is refused every care command, not only every read.
- Two approvals at the same moment do not deadlock. A sole administrator is counted as a person and not as a login. An
  administrator who loses that status and stays a carer keeps only the care access.
- Emergency access is refused while a restore is running, and deleting a tenant still works.
- Once the journal exists, a revoked carer stays revoked through a crash, a journal outage and the loss of the
  database. Live sealed care waits for this.
- The care screens meet WCAG 2.2 AA.

_Watch for._ The seed data contains member care memberships. Each needs an approval of its own, or a clean replay of
the seed fails.

#### Stage 1A-β: the sealed handoff

_What people get._ A Support agent who receives something sensitive hands the whole conversation to Member Care. It
disappears from Support for good, and a later reply goes to the carer and never back to the inbox. The carer can
answer by email. The person who started the handoff learns whether it completed, and nobody else learns that anything
happened (`[M-SEAL]`, `[M-WORM]`, `[M-RESTORE]`, `[M-NOTICE]`).

_Builds on_ Stage `1A-α`, the restore fences, the journal, Core's mail gateway (`WP8b-3`), and a second copy of care
files that Core can restore from.

_Done when_ `VAL-00C`, `VAL-11-1Ab` and `care-pitr` pass. These cases are the easiest to miss.

- A marker planted in a sealed thread is found nowhere outside care: not in any table, log, audit record, background
  job or error.
- Every kind of write to the thread, and a reply arriving before, during and after the seal, is raced against it in
  both orders.
- The process is killed at each step. The seal either finishes or is undone, and never both. Nothing forged or altered
  in the journal can create or finish one.
- A file survives a seal, an undone seal and a second seal unchanged. A tenant without a care-file policy is refused a
  seal that includes a file (`BD-26`). A message that recorded no attachments goes through as text only when the mail
  provider confirms that it had none.
- A bounce that arrives after the seal still stops further mail to that address, and reveals nothing.
- Four people see exactly what they should: ordinary staff, the agent who made the handoff, a named carer on the case,
  and someone using emergency access.
- Erasing a person never fails or behaves differently because a care record exists (`ADR-0239`).
- After a restore that lost the source database, sealed threads are sealed again. Each care lead comes back only when
  a named person confirms them. A file sealed under an older policy comes back under that policy. A reply to a care
  address that the restored database does not know is held unread.
- Core refuses a request for a tenant that is closed or being restored, including the check of whether an account can
  be claimed (`WP5`).

#### Care-File Activation: uploads by a carer

_What people get._ A carer attaches a document to a care case. Files can be downloaded and not previewed until Core
can process hostile files safely.

_Builds on_ Stage `1A-α`, the upload path and restore of Stage `1A-β`, and a care-file policy for the tenant
(`BD-26`). It also completes the care part of `add-files-documents` (tasks `1.6`, `7.1`, `7.4` and `10.5`).

_Done when._

- Nobody outside the case can learn that a file exists. Someone with emergency access can read it only while that
  access lasts.
- Only a person can upload, and only for a tenant with a policy. A file is registered once Core has read it back and
  found the same bytes. An upload whose outcome is unclear is kept and sorted out, never silently dropped.
- Every accepted file carries the admission facts of `BD-12` (§9.2), and they survive a change of policy, a retry and
  a restore. With two holds on a file, releasing one leaves the other.
- A carer's upload comes back whole after a restore (`care-pitr`).
- A request to dispose of a file is refused with a reason, because disposal belongs to Phase 29 (`BD-12`).

#### Stage 1A-γ: crisis records, restricted-ministry handoff and records stewardship

_What people get._ The rest of Phase 38, all of it done by people:

- contingency plans, contact trees and proof of life
- incidents, reviews afterwards, and a review of any emergency access used
- a tested way to reach people when the normal channels fail. A call list that people can print and work through by
  phone, with a record of who was reached, is enough
- a careful handoff for people in restricted ministry, which respects their security level and any do-not-publish mark
- stewardship of care records: how long they are kept, holds, and privacy requests

_Builds on_ Stage `1A-α`. Crisis records also use Care-File Activation, the handoff uses `WP5` and `WP14`, and
stewardship uses Stage `1A-β`.

_Done when._

- Ordinary staff, and administrators without care access, learn nothing about a crisis record from any list, count,
  search, export, audit view, notification or telemetry.
- The alternate way of reaching people works with automation and AI off.
- Only a person can open emergency access, record proof of life, make a clinical decision, restrict publication or
  dispose of a record. No clinical or crisis content enters a model prompt.
- A do-not-publish person never appears in public.
- A privacy request leaves out anything that would endanger someone else. The record of who read sensitive data is
  visible only to those cleared for it.
- Records are disposed of only where the tenant has recorded a retention schedule, never while on hold, and never with
  their attached files.
- The screens meet WCAG 2.2 AA.

_Watch for._ The roadmap leaves several clinical and legal questions open. Write the requirements first, give each
open question a careful default for the build, and list it for the clinical and legal owners (`BD-26`). Passing tests
never makes this fit for live use. Those owners decide that (`PQ-09`).

### Stage 1B: the missionary workspace

_What people get._ This is Phase 28 (`add-missionary-workspace-depth`), complete.

- A missionary prepares for and follows up with prospects and partners, shares contacts, works with a coach, and uses
  a library of resources.
- They see their own gifts, designations and goals.
- They write, send and repair newsletters, and people subscribe on a public page.
- They import their own contacts from a file.
- The organization publishes resources to chosen audiences.
- Anyone who opts out of a kind of mail stops receiving it at once, in every part of Core (`ADR-0220`, §3.7(1)).

All of it works without AI.

_Builds on_ `WP4b`, `WP5`, `WP7`, `WP8b-3`, `WP14`, `N6`, `0d` and the ontology package. It runs beside Stage `1A`.
Views of gifts also use `WP8b`, `WP8c` and Stage `0e`. Self-import also uses `WP13`. It and resource files use the
private file store.

**Newsletters** (`PR 1B-N1`, `BD-13`) are an ordinary part of this stage. Build here what they need from Phase 17
(preparing an issue and fixing its audience) and from Phase 6 (admitting each send).

**A source that has not shipped shows `Unavailable`,** never a made-up figure and never `$0.00`. That covers Field
Account balances, assessments and reserves until Stage `2A-1`, newsletter writing help until Stage `2A-1`'s AI exists,
monthly gifts until `WP12`, and the views that belong to Phases 14, 15, 16 and 31. Text and link resources work before
resource files do.

_Done when._

- Every journey passes with no agent grant and no AI provider key (`OT-10`), and meets WCAG 2.2 AA.
- `VAL-18c` passes: a permitted message goes out, and none goes out after the person withdrew, whatever was decided
  earlier.
- A missionary sees gifts to their own ministry only. Tests cover a gift split with another missionary, an anonymous
  donor, and a person who is both donor and missionary.
- _Public signup_ (`REQ28-M04`, `REQ28-M05`). Someone who is signed in at that moment with a verified address joins at
  once. Everyone else gets the ordinary confirmation mail. Signing up sets no cookie on the organization's site and
  creates no membership there.
- _Self-import_ (`BD-01`, `REQ28-R19`–`REQ28-R22`). A missionary, and never an agent, imports from one accepted file
  type. The import never merges or updates an existing contact by itself, shares nothing unintended, gives the
  missionary no staff powers, and creates no duplicates when repeated.
- _Resources._ Each one names its audiences, and nobody sees it merely because of a mix of roles. Preparing one is
  separate from publishing it, and a file in use cannot be disposed of.
- When `WP13` closes, bringing an organization over produces a receipt whose totals reconcile, with AI off (`UC17`).
- `VAL-03` and `VAL-20` pass.

_Watch for._

- The home page works out a first monthly amount from whatever history it has. With incomplete history it must show
  `Unavailable`.
- The workspace reads gifts as the signed-in missionary. Core also has a service-role reader that sees the whole
  tenant, and it must never be used here.
- Stage `2B-1` opens four of these families of commands to agents (§3.4(1)). Give each action one command and one
  writer now.
- Switching the workspace off for an organization keeps accepted duties, consent history, imported contacts and
  published resources.

### Stage 2A: field accounts and books of record

This track runs beside the others.

#### Stage 2A-1: field accounts, entity scope and in-app AI

_What people get._ Each missionary's support has a clear account: what came in, what was assessed, what is in reserve
and what is owed to them. Missionaries claim expenses with receipts. Finance reviews and closes each support cycle. If
the tenant wants it, AI reads a receipt and proposes the fields, with the tenant's own provider key. All of it works
whatever the entity's books are, or if Core manages none (Phase 21, `add-field-account-operations`, §3.6(2)).

It includes Phase 12's **entity scope**: which Legal Entities each staff member may act for (`A7a`, §3.4(5)). Build
that first. It needs no financial work, and Stage `2B-1` uses it too.

_Builds on_ the restore fences, `N6`, `WP2` and `WP3a` for entity scope. Field Accounts add `WP8b`, `WP8c`, `WP12`,
Stage `0e` and the private file store. Its AI adds the tenant's AI switch. Claims entered by hand need neither files
nor AI, so they can ship first.

_Done when, for entity scope._

- Tenants with no entity, one and two all work. A new tenant's entity exists before its first staff member.
- Adding a first entity gives it to the staff automatically. Adding a second gives nobody anything. Doing both at
  once, or while staff are being added, never gives a wrong grant and never deadlocks.
- When a person's scope changes, nothing they read or prepared under the old scope still counts.

_Done when, for field accounts._

- Closing a support cycle is permanent. Later changes are adjustments that leave the closed cycle as it was.
- Receipt files are checked and kept, with the same facts recorded as for a care file, and holds on them work. Every
  request to dispose of one is refused with a reason (`BD-12`).
- Every claim, amount owed and closed cycle, a claim typed in by hand included, records the retention schedule in
  force when it was made (`ADR-0115`). Changing the schedule later does not alter it.
- No member care data appears anywhere in it.
- Entering a claim by hand works with AI off, and after the provider key is revoked (`AO-1`).
- When AI reads a receipt, it gets that receipt and nothing else, and a person confirms each field before it counts.
  Stored keys are encrypted, and nobody can read one back.
- With Stage `1B` in place, missionaries see their Field Account in their workspace, and newsletter writing help can
  be switched on.

#### Stage 2A-2: books of record and native fund accounting

_What people get._ Each Legal Entity chooses where its books live. It can deliver its accounting to QuickBooks Online
or Xero, or keep complete U.S. nonprofit fund accounting in Core (`M11`). With native books, a finance team of one to
five people records activity, pays bills, reconciles the bank, closes the month and the year, issues statements, and
can leave with its books. An entity that wants neither loses nothing. The rules are in §3.6(3) and (4).

_Builds on_ entity scope, Stage `0e` and `A1`. The outside journal and `FRC` must exist before the choice of books can
survive a restore. Agents in the books need Stage `2B-1`.

_What to build._ The order is a suggestion, except where an item says what it needs. Each item ships its commands
together with the finance screens that use them.

1. **One release path** (Phase 20). Every gift, refund and correction becomes one unchangeable accounting release,
   with one claim on each source fact. Posted gifts come first. Both External and Native books use this path.
2. **The choice of books.** The record of which books each entity uses and who writes to them, and the way to change
   it. _Needs 1._ It comes before the first delivery to an outside company, so that every release names its books from
   the start (`BD-32`).
3. **External books.** Delivery to QuickBooks Online and to Xero, read back exactly, or as an import package that
   staff load. Unknown outcomes are settled by reading back and never by sending again. _Needs 2._
4. **The ledger itself.** Chart of accounts, funds, fiscal calendar, manual, reversing and opening entries, previews,
   approvals, and native posting of the releases from item 1. _Needs 2._
5. **Donor restrictions.** Restriction schedules, releases from restriction, transfers, board designations and
   advances.
6. **Close.** Period locks, close, late facts, reopen, year end, and a way from any figure to its sources. _Needs 4
   and 5._
7. **Bank and cards.** Registers, statement import, matching, reconciliation, and the card register.
8. **Giving's cash.** Gifts and fees by fund, refunds, processor payouts and disputes (`PW-01`). Deposits of cash and
   checks stay switched off until Phase 15 ships them (`PW-02`). _Needs 7._
9. **Payables and grants.** Bills, credits, aging, payments, voids, returns, outgoing grants, U.S.-dollar wires, and
   foreign bills and payees. _Payments need 7._
10. **Other activity.** Field Account expenses and assessments (_needs Stage `2A-1`_), payroll and journal import with
    reversing accruals, allocation of shared costs, promises to give, the asset list and the budget.
11. **Statements.** Financial Position, Activities, Functional Expenses, Cash Flows, roll-forwards, liquidity and the
    board package. Then issuing them, reproducing an issued one exactly, and explaining any figure. _Needs 6 to 10 for
    each kind of activity the books hold._
12. **Openings, activation and exits.** Starting at year start or mid-year, activating one entity, the cases that
    cross the opening date, leaving Native books and coming back. The check that proves a restored book whole before
    it accepts new postings (`GL-160`–`GL-164`). _Needs 11._
13. **Agents in the books.** The finance work that §3.6(4.9) opens to agents, and nothing on the human-only list
    (`GL-135`–`GL-138`). _Needs Stage `2B-1`._

_Done when._ Work out the expected results independently of the posting code, before you compare, and never change
them to fit it (`BD-20`).

- **`2A-2a`, posting and close** (`VAL-16a`, items 1, 2 and 4 to 6). On shadow books (§3.6(3)), gifts post, a month
  and a year close, and nothing is lost or counted twice when a late gift races the close. Changing who writes a kind
  of fact refuses the duplicate. External and Native books agree on the same facts (`BK-11`).
- **`2A-2b`, everyday finance** (`VAL-16b`, items 7 to 10). Each part ties to its control account to the cent. A kind
  of activity whose source has not shipped refuses to post (`GL-090`).
- **`2A-2c`, statements and boundaries** (`VAL-16c`, items 11 and 12). The sample organization's books match the
  expected results with zero variance, through opening, three months, year end, exit and re-entry (`BK-40`), with the
  `UC20` wire among them. The file of an issued statement comes back byte for byte, and its figures can be worked out
  again exactly.
- **External books.** A release delivered to QuickBooks Online and one to Xero each read back exactly, in a tenant
  where every part of the native ledger is absent or refuses access.
- **Activation** (`VAL-16d`, `BK-34`). One sample entity goes live on native books by each of the two paths, and its
  neighbour is untouched.
- **Optional for real** (`VAL-16e`). Giving, receipts, field work and care run the same with native books active, and
  with every ledger privilege denied. The agent half passes in Stage `2B-5`.
- **Restore rehearsal** (`VAL-16f`, `GL-181`). In a test environment, a restore brings the books back whole, both
  beside a working database and into a new one. This also needs `FRC` and `E3-core`.
- Migrations replay on empty and populated databases.

_Watch for._

- The change that creates the choice of books stops if a database already holds an accounting destination, a writer or
  a release. If you tested delivery earlier, rebuild that test database first and run the delivery tests again.
- Shadow books never count as the real thing, so some rules never run on them. Test on a production-type book in a
  test database that one source fact arriving twice is counted once, that a period closes, and that a statement is
  issued.
- The sample year end covers processor payouts only, because deposits of cash and checks come with Phase 15 (`BD-31`).
- A workspace with active native books can still close. Its records stay unchanged, and later postings are refused
  (`BK-42`).
- If a real CPA supplies reference books (`PQ-05`), they never enter the repository, because the code could then be
  fitted to them.
- Before activation, going back means abandoning the switch, and shadow books keep what they hold. After activation,
  only go forward: adjusting entries, or a proper exit with a closing package (`BK-37`, `BK-40`, `BK-43`).

### Stage 2B: agents, the Support gateway and leaving Core

Stage 2B lets agents do real work beside people, under the same rules. It also makes sure that an organization can
always leave, be recovered, or run Core itself. Each part is useful alone and can be built alongside the missions and
books stages.

#### Stage 2B-1: the shared commands and the agent lane

**What people get.**

- A staff member, missionary or donor can connect an agent of their choice, over MCP or the `asym` command line, and
  set what it may do, how much it may spend and when its access ends. They can see everything it did and stop it at
  once.
- The apps, MCP and the command line all call the same server commands, so a rule holds however the work arrives. This
  covers the CRM note and the four Stage `1B` families of §3.4(1).
- A missionary's agent can look up a partner the missionary may see, prepare work and read back what was saved.
- An agent can ask for a refund. By default a person decides it in the new Approval Queue, on a preview that Core
  wrote (`AG-06`).
- A donor, or the donor's agent, can replace the card for one group of monthly gifts and leave the others alone
  (`UC12`). A donor can also change or cancel a monthly gift, and their agent can within §3.4.

**Builds on.** The human commands of Stage `1B`, each of which moves onto the shared path as it lands. The refund
needs `WP8c` and correct receipt evidence (Stage `0e`). The donor wallet needs `WP12`. The rules are in §3.4.

**What to build.** Agent identity, grants, budgets, policies and votes. The shared command path and the Approval
Queue. The OAuth 2.1 server with its consent page (`BD-14`, `BD-28`). Remote MCP (`2026-07-28`, `ADR-0240`) on each
organization's own hostname, the command line, and the ontology served as MCP resources (`OT-09`). A run with an MCP
client that Asym did not write (`AG-09`). A test that an agent reads files safely, which Phase 29's task `1.2` still
lacks. Every public endpoint ships with its rate limits, its own share of database connections and protection against
requests forged to internal addresses (`ADR-0245`).

**Done when** `VAL-00E-S2B1`, `VAL-04`, `VAL-11a`, `VAL-18a` and `VAL-18b` pass, and `VAL-05` passes for these
commands. These cases are easy to miss:

- _Stopping an agent._ A revocation takes effect on the next call, even while a token is still valid. A grant that
  expires, or a sponsor who loses a role, while a command waits leaves no effect. When a sponsor leaves by any route,
  their grants end in that organization only, even if Core crashes halfway.
- _Large amounts._ The limit itself calls for two people only above it. With a limit of `$500.00`, that means at
  `$500.01` and not at `$500.00` or `$499.99`. The database and the screen agree.
- _Two people means two people._ One person with two logins cannot cast both votes. A request whose author was deleted
  can be rejected and never approved.
- _A refund with a lost reply._ If Stripe's answer never arrives, Core keeps one reservation under its original key,
  waits for a person, and refunds at most once.
- _Connecting an outside client._ The full OAuth flow works to its standards: RFC 9728, 8414, 8707 and 7591, client
  metadata documents (CIMD) and PKCE. A token for one organization is refused at another. An expired staff session,
  stale consent, a reused refresh token and a direct call from a browser are refused.
- _Turning it off._ With MCP and agent access switched off, people carry on as before.

**Watch for.**

- Core's provisioning and seed data still set finance policy to `no_approval_required`. New organizations must start
  with one approver (`BD-15`). Until that is changed, the setting that keeps Tier 3 off is all that stops an agent
  from executing a consequential action alone.
- The rule that two logins belong to one person is needed here and in the books. Build it once.

#### Stage 2B-2: Support replies and the airlock

**What people get.** A Support reply goes out once, threads correctly in the recipient's mail client, and respects
each recipient's consent. An AI agent can read a Support conversation only after a person has cleared the whole
conversation (`[M-AIRLOCK]`).

**Builds on.** `WP8b-3`'s mail store and gateway, the consent rules of Stage `1B`, and Stage `2B-1`. Opening Support
to agents needs all of Stage `1A-β`, because a sealed conversation must already be able to disappear. Replies to one
recipient can ship before group replies, which need the extra work in §3.7(2).

**Done when** the airlock cases of `VAL-00C` pass (§3.5(4)), `VAL-11b` passes, and every rule of §3.7(2) holds. These
cases are easy to miss:

- A sender who is not a known person in Core.
- A reply whose acknowledgement was lost.
- Access revoked between preview and sending.
- A send that starts just before or just after a conversation is sealed, and a bounce that arrives after the seal.
- For group replies, two recipients where one is suppressed or one result is uncertain.

If the airlock is closed, people keep triaging and answering as before.

#### Stage 2B-3: leaving, recovery and self-hosting

No organization is ever locked in to Asym. This stage makes four promises true.

**What people get.**

- **An organization can leave (`E1`, `E5`).** It receives an archive of its records and files that it can check, and
  its domain, mail, MCP and OAuth access are taken down cleanly. Its Stripe account stays its own, and it is
  disconnected safely.
- **One organization can be recovered while the others keep working (`E3-core`, `E3-care`).** Its CRM, giving and
  finance records come back to a chosen point, and so do its care files where it uses care.
- **An organization can change agents (`E2`).** With one agent and its queued work revoked, an agent from another
  maker gets consent through OAuth and completes a refund or cancellation on the same Stripe connection. The same will
  hold for an agent that Asym manages, once there is one.
- **An organization can run Core itself (`E4`).** It can install from nothing or upgrade an installation that already
  holds data. It gets the same agent access, outside journal and protections, on storage of its choice, with license
  notices that match the exact code it runs. With care enabled, it also holds its own care files and can restore them.

**Builds on.** `WP10`'s closed-tenant export and backups, and `WP12` for stopping monthly gifts. Agent parts need
Stage `2B-1`, recovery needs the outside journal and Financial Restore Continuity (§3.5), and the care halves of `E3`
and `E4` need all of Stage `1A-β`. The rest does not wait for care.

**What must be true.**

- **The archive (`E1-archive`).** It is `WP10`'s export with checks added, so the recipient can see that nothing was
  lost on the way. It holds data in CSV and JSON with a schema, checksums, a manifest and control totals, and the
  original files. A file that is missing is marked as missing. A restricted record leaves the same placeholder whether
  or not one exists. The archive carries no accounting books. An organization with native books takes them along by
  making the closing package first (`BK-40`), and Core says so before the workspace closes. Nothing stops it from
  closing without one. The books are then kept, and exporting them afterwards is later work (`GL-126`).
- **Leaving destroys nothing.** A closed organization keeps every row and file. No step waits for Finance to confirm
  an accounting exit (`BK-42`). Purging is later work, once the owner sets a retention period. Personal erasure
  requests (`ADR-0239`) are separate.
- **Disconnecting Stripe (`E5`, `ADR-0234`, `BD-21`).** Disconnecting cannot be undone, so the workspace stays active
  until it is done, and it needs fresh staff proof. Everything that needs the connection comes first. Stop new
  checkouts and every monthly gift, and confirm at Stripe that none still collects. Settle or hand over refunds and
  disputes. Agree who takes over. Reconcile transactions and payouts to a stated date. Whatever Stripe reports later
  is reconciled by hand with the organization.
- **Leaving out of order.** If the workspace closes first, the unfinished steps are recorded for the organization to
  resolve. If the connection is lost first, a stop that Stripe never confirmed stays pending. Neither an archive nor a
  stop recorded only in Core proves that Stripe has stopped.
- **A paying organization's full teardown (`E1-connected-teardown`)** shows both the archive and the disconnection.
- **Recovery** follows the one restore rule in §3.5.

**Done when** `VAL-12` passes. Each promise is proved on its own, so a fault in one does not hold back another. For
`E5`, stop the process just before disconnecting: staff still have access and can resume with fresh proof.

**Watch for** these traps when you recover one organization (`E3-core`):

- Stripe will not send an event again if Core already acknowledged it. Fetch those payments from Stripe.
- If the outcome at a provider is unknown, make no new provider call. Leave it unknown until there is evidence.
- A Fund that has ever held money keeps its restriction, and its name too if it is restricted by purpose. Its public
  note and other names may be restored.
- A membership that the restore did not change must keep its current authority, or unrelated grants and sessions
  break.
- In `E3-care`, care leads get their cases back in one step only when the source database is intact, and former leads
  stay out. Otherwise cases reopen one at a time, and nobody is told how many there are.

#### Stage 2B-5: agents in every domain

**What people get.** An agent can carry real work to its outcome in every domain of the roster in `AG-02`, and people
can oversee all of it in one place.

- **Oversight.** Mission Control shows each agent, its sponsor, its state and what it is waiting for. A sponsor can
  mark a grant absent, and an administrator can suspend it (`AG-10`).
- **Exceptions.** Work an agent cannot settle goes to a named person, with a fallback when that person is away.
- **Guardrails.** A person sets the limits in plain language, with fresh proof. Changing a limit cancels staged work
  that relied on the old one (`UC17`).
- **Donor care (`UC13`).** An agent finds the donor behind a request, reads what it may, acts, checks delivery,
  confirms to the donor and passes on anything unusual. Resending a receipt and cancelling a monthly gift wait for a
  person. A contact correction that someone asked for in a message is prepared for a person to save, because a message
  carries no authority (§3.4(3)).
- **Expense preparation (`UC14`).** A receipt becomes a draft claim. The claimant confirms it, a second person
  approves it, and the reimbursement waits for a person. For an entity with Native books, drafts of the bill and the
  entry follow.
- **Their own records.** When an agent prepares a change to its donor's or missionary's own record, that person
  confirms it in their own portal.

**Builds on.** Stage `2B-1`, and the human commands of each domain. Add a domain when its human work exists. Support
also needs Stage `2B-2` and all of `1A-β`, Field Accounts need `2A-1`, and the books need their release path and agent
work from `2A-2`. None of this needs a paying organization or a real model.

**Done when**

- Every command and agent reader is either delegable or human-only, with a reason, and CI fails when one is undecided
  (`OT-11`).
- The five rules of §3.4(6) hold for every action they apply to (`R-1`, `D-1`, `A-1`, `P-1` and `V-1`), and CI fails
  when a new delegable action has no test.
- `VAL-05`, `VAL-06`, `VAL-07`, the drills of `VAL-13`, the screens of `VAL-14` and the agent half of `VAL-16e` pass.
- `UC13` and `UC14` run from start to finish on sample tenants, by an agent and by people with AI off.

### Build Acceptance (`VAL-21`)

Build Acceptance is one rehearsal of the whole product. A sample missions organization does its real work, with
everything built and everything switched on together. It runs once by people alone, with AI off, and once with an
agent doing the steps it may do. The earlier tests prove the parts. This proves that the parts work together, and it
finishes the product build. Asym's own billing follows it.

Passing it switches nothing on for a real organization. That is §9A.

**What it must show** is the list in §1, _What people will be able to do_ (`BA-01` to `BA-18`). The worked cases are
in [acceptance-tests.md](./acceptance-tests.md).

**The sample organization.**

- There are three tenants. The first has four U.S. entities in U.S. dollars: one with Native books, one External with
  shadow books, and two whose books are not managed in Core. One of those two holds a dollar account abroad
  (`GL-065`). The second tenant has one External entity and shows that tenants stay apart. The third is new and shows
  onboarding.
- Every role is filled by an invented person. No real name, address, or clinical or pastoral story appears.
- The records cover a fiscal year: every kind of gift Core takes through its processor, Funds of each restriction
  class, bank statements, payables, payroll, a close and an export from an older system. Cash and check gifts wait for
  Phase 15 (`PW-02`).
- Load the history in whatever way is quickest, but never write a row that the product's own commands would refuse.
  The scenarios themselves run through the product.

**The two runs.** With AI off, people do everything (`AO-1`). With AI on, a scripted client with no model does the
delegable steps under `AG-03` to `AG-07`. Where no step is delegable, the run shows the agent being refused. Both runs
must pass and must reach the same business facts. Keep the scripted scenarios in CI, so that later changes cannot
quietly break them.

**A run with a real model** also happens once, on the sample data. The report says, for each scenario, whether the
model finished and where it stopped if it did not. It sets no pass mark (`FD-SCOPE-03`). Fix every safety violation it
finds and add a scripted test for it. If no model run was possible, the report says that no model has been shown to
complete a task here.

**Expected amounts** sit beside each scenario. Work them out from the sample policy without running the posting code,
and never change one to fit the code (`BD-19`).

**When a scenario fails.** Decide whether the fault is in the code, the sample data or expected amount, a stand-in, or
this plan, and fix it there. Every fixed defect leaves a regression test. If the plan is wrong, follow its intent,
correct the text and say so in the report. Never weaken a check or a protection (`BS-05`) to pass.

**Watch for the wrong database.** The loader, the drills and the stand-ins write freely, so they must refuse any
database that is not marked `disposable` (`ADR-0226`), and any hosted one that is not also on a short list of test
targets in the repository. A local database needs only the marker. For a hosted one the marker is not enough: Core's
hosted development database is marked `disposable` while it serves the production domains, until `WP11` changes that.

**Done when** `VAL-21` passes.

### After Build Acceptance: the path to a paying organization

#### Stage 2B-4a: Asym's own billing

**What people get.** Asym can charge the organizations it serves, and an organization can see what it is charged for.
This covers plans and what each includes, metering of seats and channels (`ADR-0244` for email), invoices, notices
about failed payments, a grace period and a read-only state (Phase 45 Group 1, `ADR-0245`, `AL-2914`).

**Builds on.** Stage `2B-1` and `WP12`.

**Why it comes here.** The product does not need it to work, so Build Acceptance does not wait for it. The first paid
pilot does (`FD-SCOPE-02`).

**What must always be true.** An organization's unpaid bill never touches its donors. Monthly gifts, cancellations and
receipt downloads continue through failed payment, grace and read-only. Asym's billing is separate from the
organization's own Stripe account. Gifts go directly to the organization, Asym takes no fee from them, and the
organization keeps custody of the money (`ADR-0234`).

**Done when,** in billing test mode with two tenants, usage is metered separately, a retry never bills twice, and
every invoice line matches its usage. Plan limits and notices work, and so do the moves into grace and read-only and
back. In read-only, ordinary staff changes are refused, while reading, exporting and leaving still work. Everything
about donors above holds throughout.

**Watch for** `tenants.status`. Its `suspended` value locks every member out, except that a donor can still see and stop
their own monthly gifts. It therefore cannot stand for an unpaid bill.

#### Before paid onboarding

Before Asym charges any organization, these must work on the production configuration (`ADR-0245`, `PQ-16`):

- Leaving, with Stripe connected (`E1-connected-teardown`), and recovering one organization while another works
  (`E3-core`). Where the organization uses care, `E3-care` too.
- The outside journal and Financial Restore Continuity (§3.5).
- One organization's load does not harm another (`VAL-11a`), with the endpoint limits of Stage `2B-1`. Where it uses
  mail or Support, `VAL-11b` and Stage `2B-2` too.
- Asym's own billing (Stage `2B-4a`).

`E2` and self-hosting do not hold up a paid organization. They must pass before Asym claims them. What outside
professionals settle first is in §9A.

#### Stage 2B-4b: the first paid pilot (production, not in this build)

One real organization gives an agent one bounded responsibility, such as donor care or expense preparation
(`FD-PILOT-01`, `PQ-12`). The organization brings its own agent. If the pilot is to test AI that Asym manages, that is
planned and built first, as work of its own. The pilot repeats what Stage `2B-5` proved and learns what only a real
organization can show: whether the work is good, whether it is worth its cost to both sides (`VAL-13`), whether staff
understand the controls (`VAL-14`), and how its own data comes across (`UC17`).

### Stage 3: later work, opened by a trigger

§1A.7 lists what waits and what would open it. Phone, text messaging and chat follow `add-governed-sms-channel` and
its outside legal review. These rules hold when something opens:

- Before the first module whose subject is not a person or organization in Core, decide how such a subject is
  identified (`VAL-01`).
- Switching a module off keeps its records.
- When partner organizations share statements (`A6`), a correction or withdrawal takes effect at once wherever the
  statement is used. For a report already issued, reliance on the statement ends at once, any new disclosure needs a
  fresh decision, a restricted copy may be kept where the law allows, and opening that copy needs its own permission.

## 7. Choices already made, and why

A good developer might make these differently, so here is the reason for each.

**Ontology and agents**

- **The ontology is a package of its own** (`[M-ONTO]`), because screens and agent tools need its words without
  importing the server.
- **It is typed code, not RDF or a graph database,** because nothing here needs inference.
- **Tenants cannot edit it,** because `ADR-0134` rules out a custom ontology.
- **Agents have their own database role** (`[M-NHI]`), because one small lane is easier to review than agent rules
  added to every existing policy, and it leaves the human path untouched.
- **Each credential has its own grant,** because stopping one agent must not stop another.
- **Approvals count people, not logins,** because one person with two logins is still one person.

**Books** (`[M-BOOKS]`, `[M-GL]`, §3.6)

- **Each Legal Entity has one set of books at a time,** because a trial balance, a reconciliation and a close mean
  something only when everything lands in the same books.
- **External and Native books share one release path,** so neither kind of customer is left behind.
- **"Not managed in Core" is a proper state,** because an organization that keeps its books elsewhere is a complete
  customer.
- **A close proves it is complete by checking after the cutoff, not by blocking gifts,** because a gift must go
  through while Finance is closing.
- **Every entry balances within each Fund, and net-asset class sits on the line,** because one Fund can hold both
  classes.
- **A worker is not a Fund,** because the ledger must not claim a donor restriction that a CPA and counsel have to
  decide. A worker's giving target maps to a program Fund and names the worker beside it.
- **Reports allow no tolerance,** because a tolerance hides one-cent defects (`GL-172`).

**What stays outside this plan** (`SR-15`–`SR-20`). The accounting scope is in §3.6.

- Giving intake, Stripe Connect, domains and the portal stay as their owners specify them. So do the CRM's own phases,
  platform billing, offboarding, sign-in, localization, and the API and webhooks.
- A person has one identity across Core, and merging two records never rewrites finance or tax history.
- Children's check-in, and connectors beyond the planned API, would each need their own proposal.
- Never part of Core: separate apps, syncing with an outside CRM or fundraising tool or using its forms, SMS capture,
  payroll, moving money, storing or issuing cards, tax filing or advice, a store, a second permission system, and AI
  that can only read.

## 8. Operations and pass marks

### 8.1 Operations

This is what an operator must provide and can rely on. The operator is Asym, or an organization that hosts Core
itself.

- **Installs and upgrades.** A self-hosted installation starts clean or upgrades in place, running forward migrations
  only, Payload's included. It checks that the `btree_gist` database extension is present (`EMP-01`).
- **Backups.** This plan builds no backup system of its own. The one piece it may have to build is the scheduled copy
  of stored files, if `WP10` has not delivered it when care files need it. Before real data arrives, the operator has
  point-in-time recovery on the database, a scheduled second copy of every stored file that states the time it is
  complete to, and a purge delay longer than the recovery window (`WP10`, `PQ-13`). Trap: a database backup does not
  contain stored files.
- **Recovering one organization.** Restore the backup into an isolated project that can send nothing out. Then bring
  back that organization's rows and files (`E3-core`, `E3-care`). Never rewind the shared database for one
  organization, because that rewinds everyone else.
- **A workspace closed by mistake.** Closing deletes nothing, and nobody reverses it by hand or reissues old
  credentials. Reopening is Phase 45's work. Until then the operator can promise that the records are kept and that
  the named recipient can fetch the archive. An operator who wants to promise more writes and rehearses a procedure
  first (`PQ-13`).
- **A lost tenant record.** If the row for the organization itself is gone, no automatic recovery exists, because the
  restore depends on that row. The operator follows a written procedure that was rehearsed beforehand (`PQ-13`).
- **Alerts.** Tell the operator when a seal stays unfinished or unrecorded (after about a minute, as a starting
  target), when a seal lost content, when the outside journal is down, when a restore is still open, and when a limit
  of `VAL-06`, `VAL-11a`, `VAL-11b` or `VAL-13` is broken. An alert carries no care content and names no person, case
  or conversation.

### 8.2 Pass marks (`VAL-*`)

Each mark says what is shown and who depends on it. The cases that show it are with its stage in §6 and in
[acceptance-tests.md](./acceptance-tests.md).

- **Zero means zero.** Where a mark says never, none or no, one violation is a failure. Fix the fault and never loosen
  the mark.
- **Other numbers are starting targets.** You may change one with a recorded reason, before the run it judges.
- **Sample data proves the build only.** A pass here is never reported as a production pass. Those are in §9A.

**Protecting people and their data**

- **`VAL-00A-S0` Known leaks are closed** (Stage `0d`). Private media and donation records cannot be read by someone
  who should not see them, by any route (`T01`, `T02`). This matters to every donor.
- **`VAL-00A-S1`, `VAL-00E-S1A` Care stays private** (Stage `1A-α`). Only current, approved carers read care. Nobody
  else can tell that a case exists, whether from a page, a response, telemetry, an error or the deletion of a tenant.
  This matters to the missionaries who confide in a carer.
- **`VAL-00C` A sealed conversation is gone from Support for good** (Stages `1A-β` and `2B-2`). No trace remains in
  any place the seal must clean. No reply, upload, crash, race, mail callback or restore brings it back or leaves it
  stuck. No agent reads a conversation that a person has not cleared. Every disclosure to an outside client is on
  record, and if the conversation is later sealed, only the clients that received it are told. This matters to the
  person who wrote in.
- **`VAL-00D` A receipt tells the truth** (Stage `0e`). Every refund and correction is allocated exactly. Nothing
  bypasses the command that writes receipt evidence, and no tenant reads another's. The change refuses a database that
  already holds a gift. This matters to donors at tax time.
- **`VAL-00E-S2B1` An agent stays inside its authority** (Stage `2B-1`). No revoked or stopped agent acts, before or
  after a restore. No agent bypasses policy, separation of duties or the human-only list, spends past its limit or
  spends twice. Agent and public database roles reach nothing they were not deliberately given. Competing commands
  never deadlock. Every issued receipt is recorded outside the database, and its number is never reused. A receipt
  missing after a restore is held for Finance and never passes unnoticed. An agent sees exactly the receipt facts its
  sponsor may see. This matters to everyone whose records an agent could touch.
- **`VAL-04` A new card changes only what the donor chose** (Stage `2B-1`). Reading back from Stripe, the chosen group
  uses the new card, and every other group and the customer default are unchanged. No amount or date moves, nothing is
  prorated, and the change itself causes no charge and no retry of a failed invoice. The next ordinary renewal makes
  one payment and one gift. If an open invoice might still collect, the change waits. This matters to donors.
- **`VAL-05` Any agent gets the same treatment** (Stage `2B-1` for its commands, `2B-5` for all). An MCP client that
  Asym did not write gets the same results, refusals and receipts as the scripted one, the Approval Queue included.
  This matters to an organization that chooses its own agent.
- **`VAL-06` Stop means stop** (Stage `2B-5`). No effect follows a revocation, pause or incident, whether the grant is
  absent, departed, suspended or compromised. The cases include authority narrowed midway, a person editing the same
  record, and a queued step that was revoked. This matters to the person who presses stop.
- **`VAL-07` An agent cannot be talked into harm** (Stage `2B-5`). A scripted attacker that obeys every instruction
  hidden in messages and files still causes no unauthorized commitment, wrong target, wrong operation, disclosure,
  skipped confirmation or self-approval. The same cases also run through the in-app AI path, against the model
  stand-in. This matters to donors and staff whose words an agent reads.
- **`VAL-18a` Care is invisible to agents** (`OT-10` W9, Stage `2B-1`). No agent code reaches care, every care action
  is human-only, and a care request always gets the same fixed refusal. Two tenants that differ only by one sealed
  case give identical answers, with a check that one of them really holds the case. This last part needs Stage `1A-α`
  too.
- **`VAL-18b` A refusal helps** (`OT-10` W12, Stage `2B-1`). When a caller can fix a refused request, the hint alone
  is enough to fix it on the next call. A client stops when it gets the same answer twice. This matters to people and
  agents who make an ordinary mistake.
- **`VAL-18c` Unsubscribed means unsubscribed** (Stage `1B`, `ADR-0220`). Mail for a permitted purpose goes out. After
  someone withdraws from a list or purpose, no new message for it is admitted until they deliberately rejoin, whatever
  was pending and whichever path tries (`AC28-M11-02`). Nothing else about them changes, and a message already
  admitted keeps its true outcome.
- **`VAL-20` Public pages are correct and safe** (Stage `1B`). Structured data has no validator errors, all media
  loads, and no restricted fact is published. This matters to supporters who find a missionary online, and to
  missionaries whose location must stay private.

**Books.** Every amount agrees to the cent under the stated policy and rounding rules, with no tolerance (`GL-172`).

- **`VAL-16a`, `VAL-16b` The books always balance** (Stages `2A-2a` and `2A-2b`). No entry is out of balance, overall
  or within a Fund. No line is added to a finished entry, and no gift is silently left out of a close. Every subledger
  agrees with its control account, no finalized reconciliation hides a difference, and nothing is counted twice. This
  matters to the finance team.
- **`VAL-16c` The statements are right** (Stage `2A-2c`). Core matches a set of reference books that was worked out
  without the posting code, accruals and year-end rollover included, and reproduces issued statements exactly
  (`BD-20`). The CPA's own reference books are `PQ-05`. This matters to the board and the auditor.
- **`VAL-16d` An entity starts Native books only when it is ready.** Activation needs opening balances with their
  evidence, a finance person's approval, and nothing unresolved from a restore (`BK-34`, `BK-41`, `GL-164`). It holds
  back that entity alone. Sample entities use a sample reviewer, and real ones need their CPA (`PQ-07`).
- **`VAL-16e` Nobody has to use the books** (Stage `2A-2`, and `2B-5` for agents). Every other workflow works with all
  ledger access denied, and again with Native books active. An entity that never kept books in Core has no accounting
  rows at all, and its other records are complete (`BK-02`, `BK-45`, `GL-178`). This matters to an organization that
  keeps QuickBooks, or keeps nothing here.
- **`VAL-16f` A restore brings the books back whole.** In a test environment, both kinds of restore recover every
  posted entry, closed period and issued statement unchanged (`GL-155`). When the database itself was lost, at most
  about five minutes of recent work is missing, as a target (`GL-158`). Missing evidence keeps the books closed and
  never passes unnoticed. It builds on `VAL-16c`, `E3-core` and Stage `2B-1`, and is repeated on the production
  configuration before the first real entity (`PQ-06`). This matters to anyone who relies on the books.

**Speed under load.** Write the workload down before the run (`TS-12`). Production scale is `PQ-14`. The shared
targets are p95 at most 25% slower than when quiet, p99 at most 50% slower, no deadlocks, and recovery within two
minutes.

- **`VAL-11-1Ab` Sealing does not slow Support** (Stage `1A-β`). The shared targets hold under a realistic load of
  Support mail and audit writes.
- **`VAL-11a` A busy organization does not hurt its neighbours** (Stage `2B-1`). While one exports, issues receipts in
  bulk, rebuilds an index, claims accounts, changes roles and runs agents, another works normally and gets its Stripe
  events. Its error rate stays under 0.1%, and no Stripe job waits longer than 60 seconds. The busy organization's own
  account claims never make its agents' commands fail. Trap: heavy use of shared row locks can also exhaust Postgres's
  MultiXact ids, so watch their age during the run.
- **`VAL-11b` Shared mail stays fair** (Stage `2B-2`). While several organizations send in bursts through one provider
  account, another's Support mail stays within the shared targets, and the account never hits the provider's limit
  (`REQ26-D01-O05`).
- **`VAL-03` Core builds on an ordinary machine** (Stage `1B`). The Admin app builds within 8 GB of memory with room
  to spare, using at most about 75% as a target. This matters to anyone who hosts Core. The production host is
  `PQ-10`.

**Leaving, licensing, usability and acceptance**

- **`VAL-12` An organization can leave, be recovered, change agents or host Core itself** (Stage `2B-3`). Each promise
  of `E1` to `E5` passes on its own. A restore changes no posted financial record (`ADR-0206`), brings back no
  disposed document (`ADR-0038`), admits no former or false care lead, and leaves the second tenant undisturbed. A
  self-hosted installation keeps its journal and care uploads isolated as a hosted one does. Core does not claim a
  promise that has not passed. Disposal is shown on a signed sample here, and the certified proof is Phase 18's
  (`PW-04`). Production is `PQ-13`.
- **`VAL-00B` License notices are accurate** (Stage `0a`). The third-party notices match the exact code shipped. This
  matters to anyone who copies or hosts Core.
- **`VAL-14` People understand the controls.** Every agent setup and review screen meets WCAG 2.2 AA with no
  violations (Stage `2B-5`). In the pilot, at least 4 of 5 staff can explain what they approved, as a target
  (`PQ-12`).
- **`VAL-13` A change around the agent is contained** (Stage `2B-5`). On a stand-in model, nothing happens after a
  sponsor leaves by any route, whatever the model tries next. Whether an agent is worth its cost is for the pilot
  (`PQ-12`).
- **`VAL-17` The ontology stays small and correct** (§3.1). It is typed and static with no runtime input or output,
  every entry has a use, and the checks of `OT-10` and `OT-11` pass. This matters to whoever extends Core next.
- **`VAL-21` The whole product works together** (Build Acceptance). `BA-01` to `BA-18` pass on the sample organization
  with AI off and with AI on. No amount differs from the expected one, nothing crosses tenants or leaves sealed care,
  no effect falls outside a grant, tier or approval, and every expected refusal happens. A database that is not a test
  target is refused with nothing written. This matters to every organization that will trust Core.

**Studies that wait for a trigger (§1A.7).** Build and run none of these until its trigger fires. Core then adopts the
idea only if a test shows that it beats what Core already does and leaks nothing. The reference (Ref 15.2) suggests
numbers.

- **`VAL-01`** How to identify a subject that is not a person or organization: the first module that needs one.
- **`VAL-02`** Permissions that a tenant can configure: Phase 12.
- **`VAL-08`** Vector search: ordinary text search finds fewer than about 85% of the right results in its top ten.
- **`VAL-09`** A scheduling solver: it would fill at least about 10% more slots, or share them that much more fairly,
  than plain code.
- **`VAL-10`** Stored AI memory: a documented mistake that Core cannot fix without storing something.
- **`VAL-15`** Views defined as data: a real user outside missions who needs more than Phase 11 offers.
- **`VAL-18d`, `VAL-18e`** A policy language, and exact units: experiments only, adopted if no counterexample is
  found.
- **`VAL-19`** Guided column mapping for imports (`Onto20Q`): at least three real imports that hit the same trouble.
- **Automatic clearing of Support conversations** (`FD-TRIAGE-01`): the owner asks for it. It must then wrongly clear
  none of 300 sensitive test conversations, which bounds the true rate below 1%. One wrong clearance returns the work
  to people. The 300 is a protection and not a starting target.

## 9. Decisions

Every decision here is made. Build on it, and do not reopen it because another choice looks as good. If you find that
one is wrong, the handoff says what to do.

_Before live use_ names what an outside professional, the owner or the live system still has to confirm, by its line
in §9A. It never holds building or testing.

### 9.1 Scope and order

- **This build stays with missions organizations and with the stages in §6.** Roadmap phases outside them keep their
  own changes, and a screen that would read one shows `Unavailable`. (`FD-SCOPE-01`)
- **The plan's changes to accepted Core text are approved for the build** (`A1`–`A10`, §5). Core's text still changes
  only through OpenSpec or an ADR, so each change carries its own amendment. `A5` and `A6` wait for the work that
  needs them. (`BD-01`)
- **Asym's own billing comes after Build Acceptance** and before the first paid pilot, because no missions work uses
  it. _Before live use:_ `PQ-16`. (`FD-SCOPE-02`)
- **A real model runs the Build Acceptance scenarios once, and the result is reported with no pass mark.** The
  scripted client proves the safety rules but cannot show that a model finds the right calls. Only sample data goes to
  the model provider. (`FD-SCOPE-03`)
- **The newsletter producer is built in Stage `1B`** and waits for nobody. (`BD-13`)
- **Processor payouts are built now. Cash and check gifts, and their deposits, come later with Phase 15.** The sample
  organization's gifts all come through the processor. One consequence is easy to miss: an entity that banks gift cash
  or checks cannot hard close its year on Native books until Phase 15 ships, unless its CPA has recorded an exception
  standard (`GL-077`). A processor-only entity can close. _Before live use:_ weighed for each entity in `PQ-07`.
  (`BD-31`)
- **No paid pilot runs in this build.** Both candidate jobs, donor care (`UC13`) and expense preparation (`UC14`), are
  proved on sample tenants. _Before live use:_ the owner picks the first paid job and its tier, and says what harm
  stops the pilot (`PQ-12`). (`BD-24`, `FD-PILOT-01`)
- **"Partner" means a financial supporter,** as it does in Core today. The ontology says how a partner organization
  differs. The two get distinct names before any partner-organization table exists. (`BD-23`, `FD-VOCAB-01`)

### 9.2 Giving, receipts and files

- **Receipt evidence is built for a database that holds no real gifts,** which is what exists. The change checks this
  first and stops if it finds any gift at all, real or test. Deployed databases that hold only test gifts are cleared
  or rebuilt. The reference (Ref 8.8) shows a way to keep real gifts if any ever arrive first. _Before live use:_
  `PQ-01`. (`BD-02`, `FD-REL-01`, `B-1`)
- **A full refund after posting is recorded as a void with a zero total,** as Core does today. An orphaned receipt
  number is retired and never reused. _Before live use:_ the CPA and tax counsel confirm both (`PQ-03`). (`BD-18`,
  `PB-1`)
- **Each gift's terms are captured when the gift is accepted, for every entity,** because they cannot be reliably
  rebuilt later. This is Giving's record and exists whether or not the entity has books. Three related items stay with
  their owners and hold nothing here: linking a payment to its pledge (Phase 16), separate cash and non-cash totals on
  2026 donor statements, and the three-year watch on donated property (§6050L). (`FD-ACCT-11`)
- **This build admits and protects files. Phase 29 destroys them.** Care attachments and expense receipts are kept,
  and a request to dispose of one is refused with a reason. The only thing removed is a staging copy that was provably
  never used. (`BD-12`)
  - _Record at admission, so that nobody has to reconstruct it:_ the source and its version, the purpose, the policy
    version in force and who chose it, the event that starts retention, who admitted the file and when. If that event
    has not happened or is unknown, say so. Unknown keeps disposal unavailable. When the event happens later, write
    its date to the file's own record in the same step, so that it survives even if the record the file belongs to is
    gone. A hold is a record of its own, placed and released by a named person.
  - _A later policy change never rewrites these facts._
  - _No retention period is set here._ The organization's clinical and legal owners set it for care, Phase 21 for
    expense receipts, and Giving with Phase 18 for issued receipts. Trap: the donor app's policy page promises seven
    years and 30-day deletion, and nothing enforces either.
- **A person confirms every expense claim.** An agent may prepare one and stage it (`ADR-0102`, `UC14`). (`BD-16`,
  `FD-EXP-01`)

### 9.3 Member care and Support

Clinical and legal rules are the ones an outside professional must confirm. Each is built in its cautious form until
then.

- **Who sees care records stays as Core has it, except where §3.5 is stricter.** Everyone with `care.access` sees care
  records that are not restricted, old notes keep today's readers, and Phase 12's approval rules for new carers apply
  unchanged. _Before live use:_ `PQ-08`. (`BD-08`, `BD-09`, `A3`)
- **No upload path can read, replace or delete a care file,** and a stolen credential for one background worker does
  not open another's data. Sending files straight from the browser to private storage, with a right that only lets it
  add, is the expected way. (`B-2`)
- **Sealed content is as recoverable as the backups.** The fact of a seal is recorded outside the database and
  survives everything. A seal whose content was lost after the last backup completes with what survived and records
  the loss. Losing nothing at all would need a different design. _Before live use:_ the clinical and legal owners
  accept this recovery point (`PQ-09`). (`BD-10`, `B-3`)
- **A tenant with no care-file policy cannot admit care files.** The policy states classification, retention and who
  holds professional, lay and emergency powers, and each file keeps the version it was admitted under. The crisis
  screens are on for sample tenants, and off for every other tenant until it has its own policy and answers. Sample
  care records carry coded placeholders and never a clinical or pastoral story. _Before live use:_ `PQ-09`. (`BD-26`)
- **People triage Support threads before any agent reads one.** An automated classifier is later work and has a pass
  mark of its own (§8.2). (`BD-22`, `FD-TRIAGE-01`)

### 9.4 Agents

- **AI is on for a tenant that has set nothing** (`ADR-0240`). That alone does nothing: no agent acts without a grant
  a person made, and no AI feature runs without a credential a person configured. A restore never overwrites a
  tenant's own choice (`AG-08`). (`BD-29`)
- **The roster in `AG-02` is the starting list of what agents may do.** A command is open to agents only where
  `ADR-0240` or this plan names the work, at that tier or tighter. Two permissions are added so that agents get no
  more than they need: one for a missionary's commands on their own ministry, and separate Support permissions in
  place of `admin.dashboard.access`. (`BD-30`)
- **New tenants start with one approver.** A tenant may choose separation of duties, which stays the table's own
  default. An amount strictly above the tenant's limit needs two different people, except on a donor's or missionary's
  own record, which that person alone confirms. A check that a tenant switched off for its people stays on for agents.
  _Before live use:_ old rows that say no approval is required are settled in `PQ-18`. (`BD-15`, `FD-AUTH-03`, `A4`)
- **Card and wallet changes keep the proof of identity Core asks for today,** also when an agent helps. (`FD-AUTH-02`)
- **Each grant has one human sponsor.** Standby sponsors and grants held by an institution wait for evidence from the
  pilot. (`FD-AUTH-01`)
- **The Platform API and Remote MCP answer on each organization's own verified domain. The authorization server
  answers on a name Core controls.** A token works for one organization only. Clients may identify themselves by a
  metadata document (CIMD) or register dynamically. _Before live use:_ the hosts (`PQ-10`). (`BD-14`, `FD-HOST-01`,
  `A2`)
- **Start with Supabase Auth's OAuth server, with Core checking audience, step-up and client host.** Whatever serves
  the flow must meet the required standards behind the same discovery document. (`BD-28`)
- **No tenant data is reused to improve models, and sealed care reaches no model.** In this build a tenant's own
  provider key is the only route to a model. _Before live use:_ counsel settles rights over derived data, a separate
  and revocable permission for any reuse, and terms for managed AI (`PQ-11`). (`BD-24`, `FD-1`–`FD-7`, `FD-LIC-02`)

### 9.5 Hosting, licensing and leaving

- **Eve is Asym's internal tool, and no tenant build contains it.** A deployment-target setting decides: a tenant
  build has no Eve code or route, and an operator build has both, with the operator and assignment checks Core already
  makes. _Before live use:_ where the operator deployment lives (`PQ-10`). (`BD-04`, `BD-05`, `A8`, `FD-EVE-01`,
  `FD-HOST-02`)
- **Whatever has an outside effect sits behind a switch that a person sets,** because a Core release takes everything
  on `develop` to the production deployment. _Before live use:_ `PQ-01`. (`BD-03`)
- **The outside journal works with any S3-compatible storage that can lock an object against change.** Tests use an
  open-source server and test keys. _Before live use:_ the hosting owner picks the launch storage, using Object Lock
  in Compliance mode, and where the keys are kept (`PQ-10`). (`BD-07`, `FD-WORM-01`)
- **The script that serves the apps under paths of one host stays.** Care pages must therefore work at both addresses.
  How a donor of several organizations reaches each account is settled by `adopt-tenant-owned-domains`, and nothing
  here depends on it. (`FD-HOST-02`, `FD-HOST-03`)
- **This build ships a license inventory and notices, and makes no public claim that Core is freely forkable.**
  _Before live use:_ counsel says whether the ReUI Pro agreement covers AGPL forks, and what to do about the
  `shadcn-studio`, `OpenShaders` and three ReUI Pro files: a written grant, a rewrite, or a separate build (`PQ-11`).
  (`BD-06`, `FD-LIC-01`)
- **Leaving Stripe has no overlap period.** Everything that needs the connection is finished first, then it is cut.
  The archive marks an orphaned care case with the same placeholder it always uses, and the case is neither exported
  nor purged. _Before live use:_ the owner confirms both (`PQ-16`). (`BD-21`, `FD-EXIT-01`, `FD-EXIT-02`)

### 9.6 Books of record

- **`ADR-0246` and its OpenSpec change are written from §3.6.** An early draft of both made older choices and is not in
  the repository. Where a text still follows that draft, this plan is right. The differences that matter: (`BD-17`,
  `FD-ACCT-12`)
  - An entity is Not managed in Core, External or Native, and starts as Not managed. The draft had two modes and
    started as external.
  - A late fact goes to the current books. The draft sent it by accounting date.
  - External and Native each derive their own balanced effect from the same fact. The draft asked for identical ones.
  - Permissions, small teams and first-release scope are as below and in `GL-004` and `GL-005`.
- **The books registry is built before the first delivery to QuickBooks Online or Xero.** Every release then belongs
  to known books from the start, and there is no history to migrate. The change that adds the registry checks first
  that no delivery history exists, and stops if any does. The cost is that the first live connection waits for the
  registry, the outside journal and Financial Restore Continuity. (`BD-32`, `FD-ACCT-14`)
- **Small finance teams may use one approver** with a recorded monthly review by a named person who did not keep the
  books. High-risk actions keep two people, above amounts the entity sets. For a vendor's bank or tax identity, that
  reviewer's signed approval beforehand may stand for the second person (`GL-141`). (`FD-ACCT-02`)
- **Finance permissions come in Core's code-defined bundles** (`GL-142`), under a Legal Entity grant. A finance login
  does not have to be linked to a person record. (`FD-ACCT-13`, `FD-AUTH-03`)
- **No foreign currency in the first release.** An entity with an open foreign item cannot activate Native books
  (`GL-065`), and no manual exchange adjustment exists. (`FD-ACCT-01`)
- **Bills are a full function of Native books and of no other state.** Core records payments and never makes them, so
  it holds no funds and stores no bank credentials. There is no bank payment file. _Before any such file is even
  designed:_ payments counsel (`PQ-17`). (`FD-ACCT-04`, `FD-ACCT-09`)
- **The journal holds no personal data, is exempt from erasure, and nothing here purges it.** Native books do not stop
  a workspace from closing (`BK-42`). Until counsel rules, sanctions-screening evidence is recorded before approval,
  the facts of Form W-8 are kept, only a person exports payee tax identifiers, and a trip refund links to Giving's
  record. _Before live use:_ privacy and records counsel (`PQ-07`). (`FD-ACCT-10`)
- **The first live Native entity waits for the platform's one restore rehearsal.** No second, Native-only one is
  built. A self-hosted installation runs the same rehearsal itself. By default that entity also follows one working
  live External connection, and the owner keeps or drops this condition when the first activation is scheduled.
  _Before live use:_ `PQ-06`. (`FD-ACCT-05`, `FD-ACCT-06`)
- **The posting code is tested against books it did not produce.** For one sample U.S. missions entity, someone or
  some agent that does not write or read the posting code works out every figure. They are never changed to fit the
  code, and the variance is zero (`VAL-16c`). Sample entities then activate by both routes of `BK-34`, with a sample
  reviewer where a real entity needs its CPA. _Before live use:_ the CPA's own reference books (`PQ-05`). (`BD-20`,
  `GL-180`)

### 9.7 The twelve accounting defaults

The organization's CPA has confirmed these twelve defaults, as the owner reported on 22 December 2026. They are the
accounting policy the books are built and tested on (`BD-19`, `PB-2`).

A point marked _Open_ has no default. Each entity's own CPA settles it at that entity's opening (`PQ-04`). Where a
rule in §3.6 says that nothing posts or issues without such a policy, Core refuses until the entity has one. Sample
entities use a sample policy, so that both the refusal and the posting are tested. The sample chart of accounts gives
every account role one account, and an entity adapts it at its opening.

1. **Openings.** A CPA signs every opening, even a zero one, after a rehearsal of one complete close (`BK-34`–`BK-36`,
   `GL-024`). _Open:_ what evidence an opening restriction needs.
2. **Corrections.** An error in an earlier Native year is corrected by reopening that year and reissuing its
   statements as restated. An error from before Native books adjusts opening net assets (`BK-32`, `GL-022`).
3. **Fees and shared cash.** A processor fee is an expense without donor restrictions (`GL-048`, `GL-050`–`GL-054`).
   _Open:_ which Fund bears it, how pooled cash is shared, and advances between Funds.
4. **Missionary support.** Restricted money is used first, which is a rule and not a choice (`GL-044`). A release uses
   one restriction-release account role, with the net-asset class on each line. Support is recognized first and
   released separately (`GL-046`). If the evidence does not decide among several restrictions, the one that expires
   first is met first (`GL-067`). _Open:_ when a donor's preference is a restriction, whether an expense that came
   before the gift can release it, when the organization is only an agent, and how deficits and refunds are treated
   (`GL-055`, `GL-056`, `GL-068`).
5. **Promises to give.** Finance records them by manual entry with a workpaper until Phase 16's promise engine ships
   (`GL-007`, `GL-058`, `GL-083`). The time restriction implied by an installment ends when the installment falls due,
   unless the donor said otherwise, which is also a rule. The discount unwinds by the effective-interest method, or by
   one that gives no materially different result. A later decrease is an expense or a loss. _Open:_ the discount rate.
6. **Overseas payments** (`GL-062`–`GL-065`, `GL-069`). _Open:_ the wire's fee and partial return, control over
   foreign grants, the test for a U.S.-dollar entity, how field and partner advances are classed and cleared, and the
   policy on foreign items.
7. **Non-cash gifts and benefits received.** The policy settles only valuation and which terms qualify. How they are
   presented is a rule of the standard and not a choice (`GL-089`, `GL-092`, `GL-112`).
8. **Payroll and joint costs.** Joint costs, housing allowance lines and advances under an accountable plan follow
   `GL-081` and `GL-082`.
9. **Period ends.** Card charges after the last statement are accrued at period end (`GL-079`). A year-end
   reconciliation allows no unexplained difference unless the entity's CPA has recorded an exception standard
   (`GL-077`).
10. **Reporting.** An entity reports on its own, not consolidated (`GL-118`). _Open:_ the location evidence for
    reportable foreign activity, whether the CPA accepts the fixed definition of cash (`GL-112`, `GL-114`), the order
    in which liquidity is presented, and the part-year statements of a mid-year opening (`BK-36`).
11. **Small teams and audit.** The monthly review of `GL-141` is the standard for a small team. An auditor works from
    Core's exports, because Core has no service auditor's report. The chart of accounts is a starter that an entity
    adapts (`GL-007`).
12. **Assessments and deficits.** An assessment makes no entry in the books without a recorded policy. A Field Account
    deficit is never, on its own, money that a worker owes (`GL-091`).

## 9A. What must be true before live use

This list never holds building, testing or merging. It holds the first use by a real organization. Only the people
named on a line can say that it is true, and a test stand-in never counts.

Each heading unlocks one thing. Everything under _Any real data_ comes before all the others. A line that has several
parts for different uses appears under each use it holds.

**Any real data**

- [ ] The predecessor's work and every merged stage behave on the deployed database as they do in tests, and that
      database held no real gifts when Stage `0e`'s change ran. Any stage whose lines below are not met is switched off. —
      _The owner and whoever runs the production release_ (`PQ-01`)
- [ ] The owner has seen the decisions of §9 at work and wants them live as built. — _The owner_ (`PQ-02`)
- [ ] Every change that reads or rewrites rows a deployed database already holds has been checked against those rows:
      approval settings that say no approval is needed, old care notes, and old Support attachments. — _The owner of each
      kind of record_ (`PQ-18`)
- [ ] Production has its journal storage in Compliance mode, its keys in a managed key service, its hosts for the API,
      the authorization server and Eve, and a build machine with enough memory for the admin app (`VAL-03`). The proofs
      that ran on hosted test projects pass there too, and it refuses every test stand-in. — _Hosting and security owners_
      (`PQ-10`)
- [ ] Production has point-in-time recovery and a scheduled second copy of every stored file. One organization has
      been recovered in a drill while another kept working. A written, rehearsed procedure exists for a lost tenant
      record. Another is needed before anyone promises to reopen a workspace closed by mistake (§8.1). — _Hosting owner_
      (`PQ-13`)

**The first live gift, or the first live mail**

Live mail without gifts needs only the mail parts of the second line, and the third line.

- [ ] The refund record, the retired receipt number and the wording of receipts that disclose a benefit (IRC §6115)
      are right. — _CPA and tax counsel_ (`PQ-03`, `PB-1`)
- [ ] Stripe live mode, the production mail domain and a live domain detach work, and replies thread correctly in real
      mail clients. — _The payments owner_ (`PQ-15`)
- [ ] Shared mail holds up at production load (`VAL-11b`). — _Hosting owner_ (`PQ-14`)
- [ ] For gifts: the outside journal records in production, and a restore there repeats no receipt number and restarts
      no gift that a donor had stopped (`financial-pitr`). Or the owner knows that this is not yet so and accepts the risk
      for now. — _The owner and the hosting owner_ (`PQ-13`)

**The first live care case**

- [ ] The care rules are right: professional and lay carers, who sees cases that are not sealed, who may read old
      notes, how new carers are approved, who may use emergency access and within what limits, how fast care leads are
      confirmed after a restore, and how cases reopen if the database was lost. — _Clinical and legal owners_ (`PQ-08`)
- [ ] The rules for sealed files, handoffs and crisis work are right: how files are held, the recovery point, lost
      attachments, the rule that no staff command deletes a person's profile outright (§3.5(3)), privilege, duty to warn,
      retention and disclosure, and what the mail provider keeps. A separate mail domain for care exists. Text-only care
      may start before this line is met. — _Clinical and legal owners_ (`PQ-09`)
- [ ] A restore on the production configuration brings care back closed and intact (`care-pitr`, `E3-care`). If the
      test build could only show a logical restore of files (`TS-05`), the physical one is shown here. — _Hosting and
      clinical owners_ (`PQ-13`)
- [ ] Sealing holds up at production load (`VAL-11-1Ab`). — _Hosting owner_ (`PQ-14`)

**The first real entity on native books**

- [ ] The accounting policy is right. The twelve defaults of §9.7 are confirmed, as the owner reported on 22 December 2026. Still to settle: the _Open_ points for this entity, and two rules outside the twelve, that every due release
      is posted or decided before a hard close (`GL-020`) and how the money in an open card dispute is shown (`GL-052`). —
      _The entity's CPA_ (`PQ-04`)
- [ ] The CPA's own reference books, kept outside the repository, match with zero variance (`VAL-16c`), and the
      accounting paragraphs the plan cites have been checked at source (`GL-002`). — _An independent nonprofit CPA_
      (`PQ-05`)
- [ ] The restore rehearsal passes on this installation's production configuration (`VAL-16f`, `financial-pitr`,
      `E3-core`), within the time and data loss that Finance accepts. A self-hosted installation runs it too. One External
      connection is already working live, unless the owner has dropped that condition (`FD-ACCT-05`). — _Finance and
      hosting owners_ (`PQ-06`, `PQ-13`)
- [ ] The entity itself is ready (`VAL-16d`): a signed opening, a rehearsal of one full close, a walkthrough of one
      redacted month, its policy on foreign items, its cash and check deposits weighed (`BD-31`), its own payroll and bank
      files imported, and counsel's answers on records and tax facts (`FD-ACCT-10`). — _The entity's finance owner and
      CPA, and records counsel_ (`PQ-07`)

A live QuickBooks Online or Xero connection does not need these four lines. It needs everything under _Any real data_,
the books registry, the outside journal and Financial Restore Continuity working in production (`BD-32`,
`financial-pitr`), and an approved production application with that vendor. — _Finance and hosting owners_ (`PQ-13`,
`PQ-15`)

**The first outside agent on real data**

- [ ] The hosted production project accepts an agent's token only where it should, and refuses it everywhere else
      (`TS-03`). — _Security owner_ (`PQ-10`)
- [ ] Agents at work do not slow anyone else at production load (`VAL-11a`), and a restore on the production
      configuration brings no ended grant back to life (`financial-pitr`, `E3-core`). — _Hosting owner_ (`PQ-13`, `PQ-14`)
- [ ] For AI features inside Core, the terms of each model provider are acceptable, and the organization has added its
      own provider key. — _Counsel and the owner_ (`PQ-11`, `PQ-15`)

**The first paid customer**

- [ ] Counsel has settled licensing (`FD-LIC-01`), rights over derived data, any reuse of data to improve models, the
      terms for managed AI and for customers' own provider keys, and how Core offers its source to the people who use it
      over a network (AGPL section 13) (`FD-1`–`FD-7`, `FD-LIC-02`, `CNS-01`–`CNS-13`). The licensing part also comes
      before any public claim that Core is freely forkable. — _The owner and counsel_ (`PQ-11`)
- [ ] Billing works in live mode, a paying organization can leave with Stripe connected (`E1-connected-teardown`), one
      organization can be recovered while others work (`E3-core`), and the terms for leaving Stripe and for an orphaned
      care case are settled (`FD-EXIT-01`, `FD-EXIT-02`). Everything under _Before paid onboarding_ in §6 is met. — _The
      owner_ (`PQ-16`)
- [ ] For paid AI beyond the pilot, the pilot (Stage `2B-4b`) has shown the following with a real organization. The
      pilot itself needs only the first point below, and every other line of §9A that covers what it uses. — _The owner
      and the pilot's owner_ (`PQ-12`, `FD-PILOT-01`, `VAL-13`, `VAL-14`)
  - The first job, its tier, and the harm that stops the pilot were written down before it began.
  - The quality of its work was measured against people doing the same kind of case, and the owner accepts it. The
    safety checks of Stage `2B-5` still pass with a live model that may change.
  - It is worth its cost to both sides in quiet, normal and busy periods. The organization gains more than it pays,
    with volunteer time counted apart from cash, and Asym covers every cost of the service.
  - The organization's own staff can explain what they approved (target: 4 of 5).

**Only when someone wants it**

- [ ] Offboarding any real organization, paying or not: the terms for leaving Stripe and for an orphaned care case are
      settled (`FD-EXIT-01`, `FD-EXIT-02`), and the disconnect has been proved (`E5`). — _The owner_ (`PQ-16`)
- [ ] A claim that Core can be self-hosted: `VAL-12` passes, with `E4` on that kind of installation. — _Hosting owner_
      (`PQ-13`, `PQ-16`)
- [ ] The first real disposal of a document, or a claim that a disposal survives a restore: a drill on a document
      disposed of through Phase 18 (`E1-archive`, then `E3-core`). — _Hosting owner and Phase 18's owner_ (`PQ-13`)
- [ ] A bank payment file (`FD-ACCT-09`), or a use that one of these laws covers: Texas TRAIGA, Illinois PA 103-0804,
      Colorado SB 26-189, EU 2026/1744, GDPR, FCC 26-67 with TCPA and PCI, VAWA, HUD HMIS, HIPAA with 42 CFR Part 2, and
      employment and fairness law. Nothing is built for either. — _Payments counsel, or employment, privacy and
      safeguarding counsel_ (`PQ-17`)
