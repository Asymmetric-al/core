# Start here: building the Asym Core missions foundation

You are the developer. This page says what we want from you, what to read, what you may decide, and what will trip you
up. It adds no requirement of its own. A § number means a section of the plan.

## What you are building

Asym Core is one platform for Christian missions sending organizations. This build gives it a complete missionary
workspace, member care whose sealed cases stay hidden, optional fund accounting, and agents that do real work under
the same rules as people. Everything must also work with AI switched off.

The product is finished when Build Acceptance passes (`VAL-21`): a sample missions organization does a year of its
real work, once by people alone and once with an agent helping. Asym's own billing is then the last piece to build.

As of 22 December 2026 nothing in the plan has been built.

## What to read

1. [implementation-plan.md](./implementation-plan.md) is the plan. Among these documents it governs. Core's ADRs
   and OpenSpec specs stay in force until your pull request amends them (§5). Read §1 and §1A first, then the stage
   you are working on in §6 and the parts of §3 it points to.
2. §9 holds the decisions, with a short reason for each. §9A lists what must be true before real use. It never holds
   your work.
3. [acceptance-tests.md](./acceptance-tests.md) holds detailed scenarios for Build Acceptance and for single stages.
   If your design uses other names than a scenario does, keep what it observes and use your names. Where a scenario
   and the plan disagree, the plan wins.
4. [implementation-reference.md](./implementation-reference.md) is optional. It holds facts about Core, worked designs
   you may use or ignore, examples and reasons. Search it by id or by subject when you want to know more. It adds no
   requirement, and the plan can be built without it.

Core's own `AGENTS.md` files and source tell you how Core works today. Trust them over any description here.

**About this folder.** These documents live in the repository since 22 December 2026, and the repository is public. When
you correct the plan, do it in the pull request that needs the correction. The plan's earlier revisions, reviews and
research are kept outside the repository, and you do not need them.

## What is yours to decide

Everything the plan does not say, and that is most of it: design, order, tools, names, tests, and how you split the
work. Build the simplest thing that keeps the properties the plan states. Start early, stub what is missing, and work
on parts in parallel when that helps.

**When the plan is wrong or silent, you decide.** Follow its intent, correct the plan along with your change, and
carry on. Expect to need this, because nobody has run these designs yet. Ask the owner only when an answer would
change a promise to people, weaken a protection, or drop something the plan promises. Carry on with other work while
you wait.

## Lines you must not cross

- **Sample data only.** No real organization's records, no live money and no live sealed care until §9A is met for
  that use.
- **Protections do not move (`BS-05`).** Nothing relaxes tenant isolation, the hiding of sealed care, separation of
  duties, the list of things only people may do, limits a tenant has tightened, or consent. Never weaken a test to
  make it pass.
- **Core's own rules apply:** its pull request reviews, its CI, and OpenSpec for changes to accepted text. The owner
  has approved this plan's changes to that text (§5), so you may write them without asking again.
- **Merging has effects outside the test environment.** Core's releases carry everything on `develop` to the
  production deployment and migrate its database. It holds no real organization's data yet, but it is not a test
  database. Keep anything with an outside effect behind a switch that is off.

## Good places to start

_Where to start_, at the top of §6, gives a sensible order and says why. In short: confirm that the predecessor's work
behaves as the plan assumes, settle the four unknowns listed there with throwaway code, build the shared foundations,
then finish one usable slice at a time.

If you want a first piece today, these wait for almost nothing:

- The license inventory and notices (Stage `0a`).
- The Eve lockdown (Stages `0b` and `0c`).
- The ontology package (`PR ONTO-0`).
- The accounting documents: apply the patch and correct it, or write them afresh.

The native books are the longest chain, so look at them early.

## Facts and traps

These were read on `develop` on 22 December 2026, unless a line says otherwise. Core moves every day, so check each
one against current `develop` before you rely on it.

**The predecessor program (`build-crm-cms-database-foundation`, #2671)**

- It is still being built, in the same tables. Its `tasks.md` showed 35 of 60 tasks done, but the boxes do not match
  the code. Judge a piece by its code and its tests.

**OpenSpec**

- Seven of the changes the plan names did not exist yet. The stage index in §6 marks them _new_. Create one when you
  need it, and rename or combine them as you see fit.
- `A1` to `A10` in §5 are not in Core's text yet. Each one belongs in the pull request that first needs it.

**Pull requests and CI**

- A green pull request does not mean that the tests ran. Unless it targets `production`, the unit, acceptance, database
  and browser smoke jobs are skipped on it, and GitHub counts a skipped job as passed. They run in the merge queue,
  before the change lands on `develop`. Run the tests your change needs before you queue it, or start the workflow on
  your branch (`docs/ci.md`, _Where the long tests run_). Some Core files, `docs/ai/rules/general.md` among them, still
  say that every pull request runs them.

**Work about to land**

On the afternoon of 22 December 2026 more than a hundred pull requests were open and 44 stood in the merge queue. These
touch the first pieces. Look each one up on GitHub before you start on that piece.

- `#3511` (queued) dates an online gift by the day of payment in the Legal Entity's tax time zone. It rewrites the
  functions that post gifts and the one that creates a tenant. Wait for it before Stage `0e` and before you change how
  a tenant is created. Once it has landed, an online gift to a Legal Entity without a time zone does not post, so give
  every test entity one.
- `#3528` (queued) removes the software factory, with one whole app and part of the build tooling. Take the final
  license inventory, and change how Eve is built, after it.
- `#3389`, `#3456`, `#3469` and `#3496` (queued) change Eve screens, routes or exports. You can write the Eve refusal
  tests now. Move or delete Eve code after these four.
- `#3533` (not queued) corrects the wording on Eve access in six ADRs and some accounting text. Leave those sentences to
  it.
- `#3520` (not queued) refuses a new migration that can wait more than five seconds for a lock, or that runs its own
  transaction without a _Recovery_ paragraph in its header. Write yours that way now.
- `#3513` (not queued) adds a worker that deletes expired import files. The restore fences must stop it too.
- Many open pull requests change `supabase.generated.ts` and `supabase-client-inventory.json`. After a rebase,
  regenerate both with Core's scripts and do not merge them by hand.

**Migrations**

- Read `supabase/AGENTS.md` first. CI fails a migration that removes something the running release may use, or that
  holds a long lock on a large table, unless it carries a reviewed header.
- CI replays every migration as an ordinary role, not a superuser. It does so in the merge queue and not on the pull
  request. The plain local replay runs as a superuser, so run
  `node scripts/verify/supabase-migrations.mjs --hosted-defaults --nosuperuser` on an empty local database first. A
  function owned by `tenant_guard` can only be changed while acting as that role.
- CI pins the exact body of a small set of reviewed functions, the donors' monthly-gift commands among them
  (`scripts/verify/command-entry-boundaries.mjs`, `docs/security/staff-session-claim-review.json`). Changing one fails
  until its entry is updated. For most other functions no check compares the old and new body, so it is easy to drop
  someone else's rule without noticing.
- `platform.set_tenant_status` is the worst case, because several stages change it. No single file holds its newest
  body: `20270146010000_al2671_a4_sql_follow_ups.sql` replaced it whole, and
  `20270202010000_al2681_returned_gift_closing_state.sql` then edited it in place. Replay the migrations and read the
  live definition from the database.

**Support and inbound mail (for the sealed handoff, Stage `1A-β`)**

- Two writers of inbound mail arrived after `WP4b`: `tenant_guard.inbound_email_record_routing_failure` and
  `tenant_guard.support_retry_inbound_routing`. Both must respect a seal. List readers and writers from the database,
  because any written list will miss some.
- Core's mail router matches a reply to a conversation first by the message ids in its `In-Reply-To` and `References`
  headers, whatever the conversation's status. Failing that, it matches by sender and subject among conversations that
  are not resolved. The SQL expressions are in `20270135010000_wp4b_pr2_support_hub.sql`. The seal must use exactly
  the same expressions, evaluated by Postgres. If a TypeScript copy differs at all, a reply to a sealed conversation
  can appear in Support.
- Core picks up waiting inbound mail only where `initial_dispatch_request_id` is null. When a seal is undone, clear
  that link on every message that was never routed, or the mail is stranded.

**`ADR-0246` and its OpenSpec change**

- Issue #3551 writes both from §3.6 of the plan. Check that the number 0246 is still free when they are ready to merge.
- An early draft made older choices, listed in §9.6. It is not in the repository, and the plan wins over it.
- Do not write that a consequential books action by an agent will always need a person. In this build nothing posts to
  the books unattended, but the plan leaves later releases open.

**Points people get wrong**

- Only an SLA policy has a default flag to clear when it is retired. A Support team has none (`BD-10`).

## What nobody has verified

- **None of these designs has run.** The sealed handoff to care carries the most risk. It was worked out by reading
  Core and has never run on PostgreSQL. Its cost is unmeasured too, and a simple design may hold up a tenant's inbound
  mail while a seal starts. Ref 6.12 of the reference lists what waits. Test the race between a seal and an arriving
  reply first.
- **No clinician or lawyer has read the care, retention or crisis rules.**
- **The CPA has confirmed the twelve accounting defaults,** as the owner reported on 22 December 2026. That report
  does not mention two newer rules: a hard close waits for every due release (`GL-020`), and how an open card dispute
  is shown (`GL-052`). It does not cover the accounting paragraphs the plan cites either (`GL-002`).
- **Vendor behavior was mostly read, not tested,** from public pages on 10 December 2026.
- **No real model has completed a task here** (`FD-SCOPE-03`).

Build these as the plan says, and expect to find faults.
