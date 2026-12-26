# ADR-0224: Human server work runs on the caller's token, and governed writes are SQL commands

**Status:** Accepted on 2026-11-17 by the owner's instruction to implement the
CRM, CMS and database plan ([AL-2688](https://github.com/Asymmetric-al/core/issues/2688),
tracking issue [#2671](https://github.com/Asymmetric-al/core/issues/2671)).

This records target intent. It does not say that anything is built. What exists,
and what has been verified, is recorded only in the
[implementation record](../audits/core-crm-cms-database-implementation-record.md).

## Context

Most server reads and writes run with the Supabase service key today, and tenant
isolation depends on each handler adding the right filter. The audit counted more
than 180 service-role call sites. The existing `tenant_guard.enter()` takes a
tenant argument from its caller and stops a query from spilling across tenants,
but it does not check that the person behind the request belongs to that tenant.
The council weighed three server lanes: keep the service key and wrap it with a
tenant filter; a per-request `pg` connection under row-level security; and the
caller's own token with SQL command functions. It chose the third (plan, decision
3 in section 11.2).

## Decision

1. **Server work for a signed-in person runs on that person's token.** A server
   handler, Web Studio's Core calls and an AI assistant acting for a person use
   the caller-token client. The same row-level security that protects the
   browser protects the server. An agent outside the app proves itself with a
   credential of its own (amended 2026-12-25; see Amendments).
2. **Governed writes are SQL command functions.** Money, memberships, audit,
   care, consent and Support Hub audit tables have no insert, update or delete
   grant for signed-in users. A command re-checks in the database the caller's
   membership, role class and the capability the action needs, requires a reason
   where the plan says so, applies the tenant's approval policy, and commits
   every row of the operation together. Only explanations, confirmation prompts
   and routing stay in application code.
3. **Tenant commands are definer functions owned by the guard role.** The owner,
   `tenant_guard`, cannot bypass row security. A human command reads the caller
   from the session and the assignment from the request's assignment header, and
   only then sets the tenant for the transaction.
4. **Human and worker entry points are separate.** A worker command is
   executable only by the service key, takes no tenant from its caller, and is
   reached through a wrapper that derives the tenant from a stored anchor (a
   provider event's account, a gift, a publish intent, an import batch, or the
   Site, for a guest gift's intake, or, for a signed-in gift on Core's donor name, its designation (amended 2026-12-06, AL-2671 N5 part 2 pull request 2; before, the Site or home record, the donor-portal host record's ID meaning the organization's home domain, amended 2026-11-24)). The guard-owned function reads
   the anchor again under its own policy and refuses if the two disagree.
   Deferred work whose writes were not decided when the person acted stores that
   person's assignment and resolves it again before it writes. Agents outside the
   app have system entries of their own (amended 2026-12-25; see Amendments).
5. **Two named system entries complete a person's or a visitor's request.** Gift
   intake from the public site derives the tenant from the Site row for a guest
   or, for a signed-in gift on Core's donor name, from its designation, the fund
   or worker of its first line, where the giver must hold a live donor assignment
   (amended 2026-12-06, AL-2671 N5 part 2 pull request 2; before, the home record) and accepts no tenant argument (ADR-0236 adds its
   abuse controls). Publish fulfilment acts only on an intent that the
   publisher's own token recorded (ADR-0229).
6. **Commands that cross tenants live in a `platform` schema.** Provisioning,
   tenant status, support grants, an administrator invitation for a tenant that
   has none, a domain's attachment steps, closing an account and the tenant
   export are `postgres`-owned definer functions in `platform`, each checking the
   operator list and the MFA session level through one shared check (ADR-0228).
   Closing an account is the exception: its caller is the account's owner
   (ADR-0239).
7. **The service key shrinks to a frozen platform allowlist.** `withOperation`
   gives out only the caller-token client. A separate platform wrapper carries
   the service key and is the only thing the allowlist gate counts. The plan
   names two additions to the allowlist: one storage module for media, receipt
   and import bytes, and one Auth admin module.
8. **Every command function has a fixed search path, and `PUBLIC` execution is
   revoked in the transaction that creates it.** The catalog gate checks every
   definer function, including those owned by the guard role.

## Consequences

- Policies must be written for tables the server reads with the service key
  today, and governed business steps move into SQL.
- No `pg` pool and no second data stack are added to the three serverless apps.
- Under row-level security a broken read returns an empty list, not an error, so
  every handler that moves gets a two-tenant test.
- What the database does not check is stated in ADR-0227 and in the plan's
  section 5.3: row isolation inside `cms`, which Site a public gift arrived on,
  that fulfilment content is the serialized form of the versions named, and that
  an assistant's prepared effect waited for approval.
- If hosted Supabase refuses the guard role use of the `auth` schema, a command
  reads the caller from the request's claims setting instead. The WP1 platform
  proof decides which (plan section 15.2). A failed platform proof with no named
  fallback stops its package and returns to the owner. Settled on 2026-11-17;
  see the amendment below.

## Amendments

### 2026-11-17: the guard reads the caller from the request's claims settings (AL-2674)

The fallback of the last consequence applies. On Supabase's own Postgres image
`postgres`, which runs the migrations, is not a superuser and holds USAGE on
`auth` and EXECUTE on `auth.uid()` and `auth.jwt()` without the grant option,
so a grant of them to `tenant_guard` only warns and grants nothing; the local
stack would not start, and a hosted rebuild would fail the same way. So the
guard holds nothing on `auth`. `tenant_guard.caller_id()` reads the caller from
the request's claims settings with the precedence and the result of the
installed `auth.uid()`, `tenant_guard.request_claims()` returns the claims as
`auth.jwt()` does, and the guard's membership policy and the platform operator
check use them. The catalog gate fails any function in `tenant_guard` or
`platform` that names `auth`. The cost is one more place that knows how
PostgREST hands a request's claims to the database; the tests compare it with
`auth.uid()` case by case. See docs/security/tenant-guard.md, "What the guard
role holds".

### 2026-12-25: a stored agent credential also proves who is asking (AL-2898)

Decided by the owner on 25 December 2026. ADR-0240 wants agents that also work
while their owner is not signed in, but a staff sign-in ends after at most 12
hours. A Supabase Auth token cannot be given to an agent either, because it
opens the Data API directly. So an agent outside the app (over MCP or with
`asym`) presents a credential of its own: the short-lived OAuth 2.1 access token
of ADR-0240, section 3. Core stores its digest and checks it on every request.
An assistant inside the app, in a person's session, stays on that person's
token.

Agents get system entries of their own, beside the entries for people and for
workers:

- **Only Core's server may call them.** They are executable only by the service
  key and give the server no table. The one exception is what the wrapper needs
  to find the organization: the ID, digest and organization columns of the stored
  credential, in a schema the Data API does not serve. They are not part of the
  platform lane. The one server module that calls them still needs its own
  reviewed row in `docs/security/service-role-client-allowlist.json`, like the
  other callers of system entries.
- **The server passes what it received, not what it concluded.** That is the
  digest of the access token, and the domain the request came to. It never
  passes an organization, legal entity, owner, agent or right as a fact. The
  domain is only compared. Unless it is the address the credential was issued
  for, and that address is still the organization's active home domain, the
  answer is the same as for an unknown credential.
- **The database proves who is asking, on every request.** As for workers, a
  wrapper derives the organization from the stored credential. The guard-owned
  function reads the credential again under its own policy, refuses if the two
  disagree, and derives the agent, its owner and the legal entity. It refuses
  unless the organization is active, the agent is active, the credential has not
  ended and belongs to the agent's current `credential_epoch`, and the one
  assignment the agent names is live. Another assignment of the same person
  never stands in. When that assignment ends or changes its role, the
  credentials of its agents end for good and do not come back with the role.
- **The proof and the work are one transaction,** for each command. The locks of
  the proof are held until it commits.
- **An agent never holds more than its owner.** It may do what the credential's
  scope, the agent's own grants and the owner's rights at that moment all allow,
  within the permanent floors of ADR-0240. When the owner loses a right, the
  agent loses it with the next request. The risk tier still applies: what
  ADR-0240, section 6, stages for a person is staged, not run.
- **An agent entry does the same work, but is not the person's entry.** It runs
  the inner work of the person's command with every check except the one on the
  person's sign-in, which the credential replaces. It never sets or imitates a
  person's sign-in or session. An agent's request never reaches a person's
  entry, a worker entry or a platform command. Each command that is opened to
  agents has an entry that names its right in its own text; no entry takes the
  name of a command or of a right from its caller.
- **Reads go the same way,** with the limits on fields that the owner has. The
  server reads no table for an agent with the service key. Content in `cms` is
  not opened to agents by this amendment: no system entry reaches it, so it needs
  a decision of its own first.
- **It is never fresh human proof and never a second person.** What ADR-0240
  keeps for people permanently always needs that person. Where its section 6
  lets a granted agent run a Tier 3 action, the fresh proof is the one given for
  the grant. An agent never gives the decision of a second person, for its owner
  or for anyone else, and where a rule needs two people, an agent and its owner
  count as one.
- **Work that an agent leaves for later** stores the agent, its epoch and its
  owner's assignment, never a credential. Where its writes were not decided when
  the agent asked, all of them, and the right, are proved again before it writes.
  What a committed command already decided finishes as it does for a person
  (decision 4), with one difference: a step that was not yet sent to a provider
  proves the agent again first, because a kill switch stops execution immediately
  (`platform-boundaries`). The answer of a provider that was called is always
  recorded.
- **The audit row names the agent, the credential's ID and the owner.** A refused
  attempt with a known credential is recorded too, in a way that survives the
  refusal. Refusals that only repeat are not recorded one by one (amended
  2026-12-26, AL-2898; see Amendments).

The lifetime of a credential, its rotation, its binding to the organization's
address and the ways to end it follow ADR-0240. A refresh token opens no entry
but the one that exchanges it for new tokens and the one that ends its connection.
When one that was already exchanged is used again, the whole grant ends
([RFC 9700, section 4.14.2](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14.2)).
This is no privileged lane and no new database role: ADR-0225 and ADR-0238 keep
their rules. Nothing is built by this amendment.

### 2026-12-26: refusals that only repeat leave no audit row of their own (AL-2898)

Whoever holds a credential, also a stolen one, could fill the audit log by
repeating a request. So the log records where the repetition begins, not every
repetition:

- An agent's first refusal over its limit of requests in a minute is recorded.
  Requests with a live credential and other requests are counted apart, and each
  count records its own first refusal. Later requests of that minute leave no row.
- Every try to exchange or end one credential counts, also one that succeeds, and
  a refusal is recorded while the count is at most 21. A code has one count for its
  whole life. The count of a refresh token starts again after an hour and goes on
  with the token it is exchanged for. The row of the 21st try says that the limit is
  reached. A later refusal leaves no row.
- A request that is answered `busy`, or that ran out of time, leaves no row. It gave
  nothing, and it counts as one request: the limit is on requests, not on answers.

What ends a connection is always recorded, also after the limit.

## Source

- [Plan, section 5.3](../audits/core-crm-cms-database-target-architecture.md#53-what-enforces-the-boundary-by-caller),
  [section 5.4](../audits/core-crm-cms-database-target-architecture.md#54-policies-and-commands),
  [section 7.2](../audits/core-crm-cms-database-target-architecture.md#72-database-roles-by-runtime)
  and [decision 3 in section 11.3](../audits/core-crm-cms-database-target-architecture.md#113-reasoning-on-the-decisions-that-mattered-most)
- Work packages WP1 (command schema), WP4a and WP4b (server lanes), WP8 (money
  commands)
- Related: [ADR-0214](0214-path2-tenant-isolation-with-shared-native-credential.md),
  [ADR-0225](0225-database-roles-per-runtime.md),
  [ADR-0227](0227-one-policy-pattern-and-the-carried-tenant.md),
  [ADR-0238](0238-ai-assistance-has-no-lane-of-its-own.md)
