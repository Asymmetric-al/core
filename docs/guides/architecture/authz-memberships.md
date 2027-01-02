# Membership authorization foundation

## Purpose

This document defines the baseline tenant-authorization model for the platform.

- **Primary enforcement:** BFF route/handler checks
- **Backup enforcement:** tenant-scoped Postgres RLS policies

This is an MVP foundation designed for safe expansion over time.

## Role model

Role membership is stored in `authz.memberships` with one row per role assignment:

- `user_id`
- `tenant_id`
- `role` (`donor`, `missionary`, `staff`)
- `staff_role` (`finance`, `mobilizer`, `development`, `hr`, `member_care`) for staff rows
- `is_active`, `revoked_at` and `granted_by`
- `is_tenant_admin`, the tenant-administrator flag, on staff rows

### Multi-dashboard access

A single login can access multiple dashboards by holding multiple memberships in the same tenant. Each request acts under one of them, the one of the surface's class:

- Donor portal access requires a `donor` membership; on an organization's donor account address, one in that organization
- Missionary dashboard access requires a `missionary` membership
- Mission Control admin access requires a `staff` membership

## MVP permission boundaries

- **Donor:** own giving portal + own giving records/workflows
- **Missionary:** own missionary workflows and designation-specific views
- **Staff:** Mission Control operational workflows

### Staff sub-roles

Every staff sub-role keeps full admin-dashboard access. Since AL-2675 each has its own capability bundle (`packages/auth/capabilities/bundles.ts`), so they differ in what they may do beyond it:

- Finance
- Mobilizer
- Development
- HR
- Member Care

Finance prepares contributions and approves refunds and posted-gift corrections, while settings and provider actions stay with tenant administrators. Development can publish in Web Studio, Member Care holds `care.access`, and Mobilizer and HR hold the shared staff set. The tenant-administrator flag adds the administrator's bundle.

## Enforcement layers

## 1) BFF route/handler checks (primary)

- App proxies enforce dashboard-level access by the one live membership of the surface's class, which the principal resolver selects.
- API route handlers ask the one membership the request acts under for what their action needs, never a role name (AL-2675, the WP2a sweep): `requireCapability(auth, capability)` for a registry capability (plan 5.4 names it per command; staff-wide work uses the capabilities every staff bundle holds, such as `admin.dashboard.access`, `admin.crm.manage`, `admin.gifts.manage` and `admin.reports.view`), `requireTenantAdministrator(auth)` where the action is the tenant administrator's, or `requireRoleClass(auth, classes)` for the membership classes an endpoint serves. `withOperation` takes the same as `capability`, `tenantAdministrator` or `roleClasses`. Platform-only routes use `platformOperator: true`; mixed routes call `isPlatformOperator()` for the specific action. Neither checks a profile role.
- Client-side role checks are not treated as security controls.

## 2) Database RLS (backup)

Tenant-scoped RLS backup policies are enabled for platform tables:

- `public.notification_queue` (outbox)
- `public.pdf_templates` (templates)
- `public.audit_logs` (logs)

Policies are based on `authz.has_membership(tenant_id, ...)` and keep lookup paths index-friendly.

## Practical RLS design choices

- Tenant-scoped tables include `tenant_id`.
- Membership helper functions avoid heavy join chains.
- `authz.current_tenant_id()` is safe-cast from JWT app metadata and returns `NULL` when unset/invalid.

## Production hardening beyond this baseline

RLS is necessary but not sufficient as the only control. Production should layer:

1. Tenant workspace boundaries where practical (stronger isolation)
2. Gateway-level authorization checks on every sensitive route
3. Tenant-scoped API keys/credentials where integrations allow it

## Principal and active assignment (wired by AL-2675)

The resolver lives in `packages/auth/principal` (`@asym/auth/principal`), and `packages/api/src/principal` (`@asym/api/principal`, #2258) re-exports it beside the principal union. Since AL-2675 (WP2a of the CRM, CMS and database plan) it is the only way a request learns its tenant and role: `getAuthContext`, the three proxies' role check (`packages/auth/resolve-user-role.ts`) and Web Studio's Payload strategy all resolve through it. No code reads `profiles.role` or `profiles.tenant_id` to authorize. Since WP2b the page address or, in Web Studio, a signed cookie proposes the assignment (below). Work that runs later proves the assignment again when it runs (#2259, [below](#work-that-runs-after-the-request)).

### Four principal classes

`Principal` is a discriminated union. The class is carried in `kind`, never derived from a role string.

| `kind`              | Carries                                                     | Status here                                                                                  |
| ------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `human`             | `userId` plus exactly one validated `ActiveAssignment`      | resolved by `resolveActivePrincipal`                                                         |
| `external`          | a server-produced `PublicProjectionContext` only            | type only; it cannot hold an assignment or a grant                                           |
| `service_account`   | `nhiId`, one `tenantId`, `ownerAssignmentId`, `ownerUserId` | resolved, but wired to nothing ([below](#service-account-nhi-principal-preparation-unwired)) |
| `platform_operator` | `operatorId`                                                | type only; no grant, sink or break-glass                                                     |

`ActiveAssignment` is one live `authz.memberships` row owned by the session user: `assignmentId`, `userId`, `tenantId`, `revision`, `membershipRole`, `staffRole` (`null` for donor and missionary rows) and `isTenantAdmin`, the tenant-administrator flag, which only a staff row carries. These fields feed the capability registry (`packages/auth/capabilities`), which authorizes; a role name never does. `revision` is the row's `updated_at`, opaque until #670 supplies an epoch. `toHumanProjectionAssignment` maps it onto the projection resolver's `assignment` input.

### Selecting the assignment

`resolveActiveAssignment({ userId, roleClass, proposedAssignmentId?, expectedTenantId? }, reader)` reads live rows through an injected `AssignmentReader` on every call and returns `{ ok: true, assignment, selection }` or `{ ok: false, reason }`. It never throws, never caches and never falls back to a default tenant. While one page renders, `shareReadInRender` hands all its callers the rows of one read, and each still makes its own selection; route handlers, server actions and the proxy read every time ([ADR 0012](../../../packages/auth/docs/adr/0012-one-live-assignment-per-request.md), decision 16). It reads no profile role or profile tenant, no demo tenant and no login-token claim.

`roleClass` is the surface's: Mission Control and Web Studio act on staff rows, the missionary workspace on the missionary row, the donor portal on the donor row (plan 5.1). Each app's proxy sets it as the `x-asym-role-class` request header on every request it passes on, overwriting any value the client sent, and `getAuthContext` reads it there unless the caller passes it.

1. A `userId` that is not a canonical UUID is `reader_error`, with no read. A `roleClass` that is not a membership class is `no_assignment`, with no read.
2. A proposal that is not a canonical UUID is `not_owned_or_inactive`, with no read.
3. A reader failure, or any malformed row (bad id or tenant, another user's row, unknown role or staff role, a staff/sub-role mismatch, a missing or non-boolean flag, the flag on a row that is not staff, no `updated_at`, a repeated id), is `reader_error` for the whole call. Bad rows are never dropped.
4. A proposal (the person's chosen row, which `getAuthContext` takes from the `x-asym-assignment` header) not among the rows is `not_owned_or_inactive`; one of another class is `role_class_mismatch`; one in a tenant other than `expectedTenantId` is `tenant_mismatch`; otherwise it wins with `selection: "proposed"`.
5. With no proposal, the candidates are the rows of `roleClass`, narrowed (never widened) to `expectedTenantId` when one is given:

| Candidates of the surface's class | Result                    |
| --------------------------------- | ------------------------- |
| none                              | `no_assignment`           |
| one                               | `ok`, `selection: "sole"` |
| two or more, in any tenants       | `ambiguous`               |

There is no default between classes: a staff row is never preferred over a donor or missionary row, because the surface fixes the class. Nor does the resolver rank staff sub-roles or pick a tenant: two candidates or more are `ambiguous` until something narrows or proposes one. Since WP2b that is the surface's own: Mission Control and the missionary workspace take the tenant, and for a person with several staff rows there the sub-role, from the page address (`/<tenant-id>[~<sub-role>]/…`, `packages/auth/tenant-address.ts`), which their organization chooser links to; Web Studio takes both from its signed selection ([Web Studio's organization](#web-studios-organization)). The donor portal takes the tenant from the organization's verified name, when names are served (`isServeUnderPathsEnabled`) and the request arrived on one. On an organization's donor account address (`<label>.<DONOR_ACCOUNT_ZONE>`) it takes the tenant from the address: the donor proxy resolves the label and sets `x-asym-account-tenant`, which every app strips from incoming requests ([ADR 0024](../../../packages/auth/docs/adr/0024-the-donor-account-address-names-the-organization.md), `packages/auth/donor-account-tenant.test.ts`). With the zone set, the shared address forwards portal visits to the one organization where the person has an active or suspended donor account and shows the same page to people with several accounts or none. For other requests without a tenant the portal accepts only a person's one live donor membership and refuses a person with donor memberships in two tenants as `ambiguous` (`packages/auth/donor-verified-name.test.ts`). The role is checked twice: `apps/donor/proxy.ts` admits only donors to `/donor-dashboard`, and the portal's layout checks again.

`resolveActivePrincipal(session, roleClass, proposedAssignmentId, reader)` wraps the resolver. It returns a `HumanPrincipal` or throws `PrincipalDeniedError` with the deny `reason`.

### Reader and RPC

`createRpcAssignmentReader(client)` is the reader for every page, read and command. It takes a user-JWT client, calls `public.current_user_assignments()` with no arguments, and throws on an error or a non-array result. It never uses an admin client or a service-role key.

One exception reads with a second reader (AL-2671 FR-02, plan 5.5 "Tenant status by operation"). A donor of a suspended organization keeps one portal page, `/auth/monthly-gifts`: their live monthly gifts and the stop. `createRpcSuspendedDonorAssignmentReader(client)` reads that donor through `public.current_user_suspended_donor_assignments()`, which returns the caller's live, unrevoked donor rows in `suspended` organizations, in the same columns. Only `getAuthContext(…, { roleClass: "donor", tenantStatus: "suspended" })` resolves an assignment with it. That call is made by the page and by its two routes, `/api/donor/suspended/recurring` and `…/[groupId]/cancel`. It admits the donor class only, takes no test-bypass session and fails closed without the reader. The donor proxy, the sign-in callback and the portal's own gate send exactly such a donor, one with one such row, to the page; every other page, read and command keeps the first reader and so refuses them. The database decides the stop itself (`docs/security/tenant-guard.md`).

The three apps' `/no-access` pages also ask about a suspended organization, for their wording only (AL-2671 FR-75 (f)). `isSuspendedMember(roleClass)` in `@asym/auth/suspended-member` answers `true` only for a signed-in person the database itself confirms as a live member of that organization: the donor app through the same second reader, Mission Control and the missionary workspace through `public.resolve_command_assignment(tenant)` for the organization of the request's verified name. On Core's own address, which names no organization, those two ask `public.current_user_in_suspended_organization(role)` (FR-130), which answers yes or no about the signed-in person alone and names no organization. It resolves no assignment and admits nobody; an anonymous caller, a non-member and any failed read get the general text ([ADR 0022](../../../packages/auth/docs/adr/0022-no-access-names-a-suspended-organization-to-its-members.md)).

The RPC is `SECURITY INVOKER`, `STABLE` and `SET search_path = ''`, with no parameters. It returns `id, user_id, tenant_id, role, staff_role, is_tenant_admin, updated_at` for `authz.memberships` rows where `user_id = auth.uid()` and `is_active`, so the existing "select own" policy and grants bound it as well. Its EXECUTE grants are revoked by name from `PUBLIC`, `anon`, `authenticated` and `service_role`, then granted to `authenticated` only (see `docs/security/function-execute-grants.md`). It was created by `20261025120700_current_user_assignments_rpc.sql` and gained the flag in `20261117160000_membership_lifecycle_and_tenant_admin_flag.sql`, which also added it to `public.current_user_memberships(uuid)`.

### The membership row since AL-2675

- `granted_by` and `revoked_at`. A row is live exactly when it is active and unrevoked: revoking sets `revoked_at` and `is_active = false` together, and granting a role held before revives the same row. A trigger keeps that rule for every writer, and a check constraint pins it.
- `is_tenant_admin`, the tenant-administrator flag, only on a staff row. It reaches the registry as the `tenant_admin` grant, and `hasRole(…, "admin")` is true only for a staff membership that carries it.
- `authz.assignment_capabilities(assignment_id)` is the database's copy of the registry's bundle mapping and judges one live row alone. `tenant_guard.begin_human_command(tenant, capability)` refuses a command whose selected row lacks the capability.
- `public.tenant_member_directory(tenant)` returns display name, email (the login's current address) and role for the live members of a tenant, to a caller whose selected live staff row is there. Mission Control's users list (`packages/api/src/admin/users.ts`) reads it on the caller's own token, under the resolved row (`x-asym-assignment`), with its label filter and page applied in SQL.
- `public.tenant_member_profiles(tenant, profile_ids, user_ids, include_revoked, role, tenant_admin, after_membership_id, limit)` returns a tenant's memberships joined to profiles for service-key server code (`packages/api/src/shared/tenant-members.ts`). It filters by class and by the administrator flag in SQL and answers in pages ordered by membership id, 1,000 rows at most a call (the Data API's `max_rows`); `listTenantMembers` reads every page, so no list of a tenant's people is cut silently. Server code that needs a tenant's members, approvers or notification recipients reads them there: no query filters `profiles` on `tenant_id` or `role`, because a profile holds one tenant at most and a person may hold memberships in two (NR-68). The #2256 reader manifest fails on any such filter.
- **A login's address has one owner, the identity provider's record (`auth.users.email`).** `profiles.email` is the address from sign-up: a change of sign-in address leaves it behind, so nothing reads it (AL-2671, `20270318010000_al2671_login_current_email.sql`). A SQL function takes the address from `private.login_current_email(user_id)`, which only its owner may execute. Service-key server code asks `public.tenant_login_emails(tenant, user_ids)` through `loginEmails` (`packages/api/src/shared/queries.ts`), which answers only for logins that hold an account link or a live membership in that tenant. A donor login of one organization has a generated address at the identity provider. The donor's email address is its mailbox in `private.donor_logins`, and both functions answer with that. A change of the mailbox leaves `profiles.email` behind in the same way. A handler that shows a signed-in person their own address uses the verified session's (`auth.email`).

### Web Studio's organization

Payload's screens and REST calls cannot carry a tenant in their address, so Web Studio is the one surface whose organization lives in a cookie (plan 5.2, "One stated exception: Web Studio"; AL-2675, WP2b slice C).

- **The selection.** `asym_web_studio_tenant` holds a tenant and one membership row and nothing else, signed with HMAC-SHA-256 under a key derived from `PAYLOAD_SECRET`: HttpOnly, `SameSite=Strict`, `Path=/web-studio`, thirty days (`packages/auth/web-studio.ts`, `apps/admin/src/cms/web-studio-tenant-cookie.ts`). Only the Web Studio chooser's server action sets it, after checking the row against the person's live staff rows (`apps/admin/app/(auth)/web-studio/organization/actions.ts`); signing out clears it. Payload's REST routes sit under `/web-studio/api`, so the cookie reaches them and never Mission Control's `/api`. It is a proposal, not an assignment: a row the person no longer holds, live, selects nothing, and nothing falls back to another tenant.
- **Where it is read.** Three places, each judging it by the resolver's rule against the person's live rows (`decideWebStudioAccess`, `webStudioResolveInput`):
  1. The admin proxy, for a Web Studio page: one staff row needs no choice, several with no usable selection go to the chooser at `/web-studio/organization`, none goes to `/no-access` (`packages/auth/middleware.ts`). On `/web-studio/api/…` it only refreshes the session and leaves the decision to Payload's strategy.
  2. `requireWebStudioAccess` (`apps/admin/src/cms/web-studio-access.ts`), read once per request: the Payload layout on a document load, and Payload's catch-all page and the draft preview on every render, a client navigation included. It returns the document `scope` and the organization's name. A page rendered for another organization than its document's renders nothing and reloads.
  3. Payload's auth strategy (`apps/admin/src/cms/auth/supabase-strategy.ts`), for every REST or GraphQL call and every server function. Payload's own page renders and server functions act in the cookie's organization. A REST write, and every GraphQL call, must also name the document's scope in `x-asym-tenant` and `x-asym-assignment`, which the document's fetch wrapper adds. A tab opened for another organization is answered 409, with the refusal named in `x-asym-web-studio-refusal`, and the document asks the person to reload.
- **A new Web Studio server read** takes its tenant from one of those, never from `getAuthContext`, which does not read the cookie and would refuse a person with staff rows in two organizations: in a page, layout or server component, `requireWebStudioAccess(...).scope.tenantId`; inside Payload (hooks, access, endpoints), `req.user` through `getTenantContext(req)` (`apps/admin/src/cms/access/tenant-context.ts`), whose `publicTenantId` is the public tenant and `tenantId` the CMS tenant document. Never a route parameter or a value from the browser.

### What this does not do yet

- **No stored active assignment.** No table or column stores which assignment a person works under; it is validated per request. Web Studio's cookie stores only a proposal, which the resolver accepts while the person holds that row, live. Work that runs later is different: see the next section.
- **No organization chooser in the donor portal, by decision.** Each organization's donor account has its own address. On the shared donor address, a person with donor memberships in two tenants is refused and told to open the account from the organization's website or email.

### Work that runs after the request

`packages/api/src/workflows/deferred-actions.ts` names every deferred action of Core: every event, every scheduled function, publishing and Eve's schedules. Each has one class, by decision 4 of [ADR-0224](../../adr/0224-caller-token-server-lanes-and-sql-commands.md):

- `proves_assignment`: the writes were not decided when the person acted. The command stores the caller's assignment, and each part proves it again in the transaction that reads or writes. The entry names the functions that do so.
- `decided_when_asked`: the writes were decided and stored when the person acted. The entry says why.
- `system`: no person's authority is used. The entry may say why.

An action with parts of more than one kind has the strictest class.

The one check is `tenant_guard.lock_live_assignment`. The assignment must be of the same person, live, in an active organization, and hold the capability. Another assignment of that person never stands in. Publishing (`tenant_guard.fulfil_site_publish`) holds the same proof in its own text. `tests/unit/packages/api/workflows/deferred-actions.test.ts` fails when an action is missing or listed twice, and when a function named under `proves_assignment` does not reach the check.

A People import whose assignment is no longer live pauses with the reason `authority_lost`. The people already added stay and are recorded, also when the assignment ended while they were being added. A check can be started again by a person with the permission. The command that resumes a paused import is #2576.

For a held row, the reviewer supplies the authority (#2579). Each `import_review` chunk checks the original review assignment for View, Prepare and Run. Replacing an existing value also requires Replace. Losing that right releases the affected row. Losing Manage releases the remaining rows in the request. A different reviewer needs a fresh request and a new permission check.

Every event is sent from `packages/api/src/workflows/dispatch.ts`. The same test fails when product source names `client.send`, `inngest.send` or `step.sendEvent(` anywhere else, or destructures the sending function from one of them. It reads text, so a client or step under another name can pass it.

An agent's work needs a class of its own. No agent action is queued today, so the list has none. The first one adds the class, and adds to this test the rule that every function named under it reaches `tenant_guard.lock_live_agent` ([below](#may-this-agent-act-now)). Until then the test does not check a new class. `proves_assignment` is not enough: a function that proves only the owner would pass, and forget the agent. The work stores the agent's context reference in the row that its event points to, as a member's work stores the assignment.

Not covered here: work for a platform operator, whose support grants only read and admit no command (#2683), and a proof of a person's or an agent's authority inside Eve's schedules and streams.

## Service-account (NHI) principal (preparation, unwired)

An agent acts through a service account, a non-human identity (NHI) with one organization, one human owner and rights of its own (#669 slice (c), AL-2310; [ADR-0240](../../adr/0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md), section 5). The tables, the two resolvers, the database's own check and the commands that make, limit and stop an agent exist. No page calls those commands and no agent can connect: there is no credential yet.

### The tables

- `authz.service_accounts`: the organization, the owner's membership (`owner_membership_id`), a name, `is_active`, and `credential_epoch`, which is raised to end every credential issued before it. `stopped_at` and `stop_cause` are set exactly when `is_active` is false. An account has no role. `sender_constraint` is kept for credentials bound to their sender (T21); a check holds it empty until then.
- `authz.service_account_capability_grants`: one row per right the account was given, with the membership that gave it and an optional end, which is a date and never `infinity`. The key follows the registry's pattern (`CAPABILITY_KEY_PATTERN`). No row denies.

Both force row security. Only `tenant_guard` has a policy and a privilege (AL-2311): it reads the rows of the organization it has entered, and writes through the commands [below](#make-limit-and-stop-an-agent). `service_role` and signed-in people reach neither. The keys on an owner and a granter carry the organization, so the database refuses one of another organization, and refuses to move an account, a grant or a named membership to another. An owner may be staff, a missionary or a donor: the tables do not limit it. The commands do: only an administrator makes an agent, and owns it.

### What an account may do

`packages/api/src/principal/service-account.ts` (`@asym/api/principal`) answers from injected ports. Neither port has an implementation. All reads of one answer come from one snapshot, or hold a lock on the organization, the account and the membership until the action commits: otherwise an account that is switched off between two reads still gets its rights in that call.

- `resolveServiceAccountContext(nhiId, expected, deps)` returns the principal, which also names the owner's login (`ownerUserId`) for the audit record, and a small context reference (`serviceAccountId`, `tenantId`, `ownerAssignmentId`, `credentialEpoch`), or a reason.
- `resolveServiceAccountCeiling(contextRef, deps)` returns the account's own unexpired grants that its owner may use at this moment. It proves the context again and reads both sides on every call, and the clock last. Nothing is cached or stored. It never throws.

The owner's side is the answer of `authz.assignment_capabilities(owner_membership_id)`. Only `tenant_guard` may execute that function, so the real call belongs in a guard-owned command.

The resolver explains a refusal and shapes an answer. It does not authorize a write: what it read can have changed when the work commits. A command asks the database's check below.

| Reason            | When                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------- |
| `not_found`       | the ID is not a UUID, or names no account                                             |
| `tenant_inactive` | the organization is not `active`: suspended, closed or anything else                  |
| `inactive`        | the account was stopped                                                               |
| `owner_revoked`   | the owner's membership was revoked                                                    |
| `owner_inactive`  | the owner's membership is missing or not active                                       |
| `tenant_mismatch` | the account is not in the expected organization, or its owner is not in the account's |
| `epoch_mismatch`  | the credential belongs to another epoch                                               |
| `reader_error`    | a read failed, or a row is malformed or not the one asked for                         |

Every reason gives an empty ceiling. So do a reference that names an earlier owner, a grant row that is malformed or belongs elsewhere, a key on either side that the registry does not know, and a failure to read the owner's rights or the clock.

The owner's rights come from the database and the registry from the deployed app. So a new right that reaches the database first empties the agents of every owner who holds it, until the app is deployed.

`authz.assignment_capabilities` reads the membership only and still answers for a suspended or closed organization. That is why the account's reader also returns the organization's status.

The database ends a membership by setting `revoked_at` and `is_active` together, so an ended owner would read as `owner_revoked`. The same change now stops the owner's agents, so the answer is `inactive`, and it stays that: membership rows are reused, but a stopped agent does not come back with its owner's old row.

### May this agent act now

`tenant_guard.lock_live_agent(p_tenant_id, p_agent_id, p_owner_assignment_id, p_credential_epoch, p_capability)` is the one check for an agent's work, for a request that arrives now and for work that was queued earlier. A guard-owned command enters the organization, calls it in the transaction that reads or writes, and goes on with the context it returns, the owner's `tenant_guard.command_context`. Only `tenant_guard` may execute it. `tenant_guard.begin_agent_command` calls it for a request that arrives now ([below](#prove-an-agents-token)); no work is queued for agents yet.

- **The owner's half** is `tenant_guard.lock_live_assignment`: the organization is active, the membership is live and holds the right.
- **The agent's half**: the account is in this organization, belongs to that membership, is active, has the epoch the caller names, and holds a grant of exactly this right that has not ended. The right is still one that agents may have (`authz.agent_capabilities()`).
- **It joins three queues first**, transaction advisory locks, as a sharer and always in this order (`private.share_agent_work`, `20270357366420`). There is one for each kind of row that a person's command may need alone, and a command takes only its own one, alone, after the caller's right was shown without a lock:

  | Queue                                       | Taken alone by                                                                                                                                                             | The row it then waits for        |
  | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
  | `agent_work_organization:<organization id>` | `private.lock_tenant` (`private.hold_agent_work_for_organization`), so a role change and every step of an invitation                                                       | the organization's               |
  | `agent_work_members:<organization id>`      | `revoke_membership`, `set_assignment_legal_entity` (`private.hold_agent_work_for_members`)                                                                                 | memberships                      |
  | `agent_work:<organization id>`              | `make_agent`, `set_agent_rights`, `stop_agent`, `stop_all_agents`, `allow_agent_connection`, `end_agent_connection`, `end_program_connections` (`private.hold_agent_work`) | the agent's, or its connections' |

  Such a command waits for the requests under way, and later requests wait for it. Without a queue, requests that overlap would pass a waiting stop for as long as they keep coming, because a waiting row lock does not hold back a new shared one. With one queue for all, a stop would also wait for whatever people's command an invitation is waiting for. A request that waits at one queue does not hold the later ones yet.

- **It locks** the organization, then the owner's membership, then the agent, all `FOR SHARE` until the transaction ends. So whoever ends the authority either commits first, and the work is refused, or waits for the work. Take the queues and these locks in that order and never the other way round. Lock all memberships a command needs in one step, in the order of their IDs. The trigger that stops an owner's agents must take no queue: it runs with the membership locked.
- **A new function** that writes memberships or their Legal Entities, locks a membership or the organization alone, or takes one of the queues gets its place in `agent-queue-order.realstack.acceptance.test.ts`. That test reads the text of every function in the catalog for these tables by their full names. It does not see a name put together at run time, a view or a cascade.
- **A grant has no lock of its own.** Whoever adds, changes or removes a grant first locks the agent's row `FOR UPDATE`. Without that, a right can be withdrawn while work that uses it is under way.
- **It refuses** with `42501` and one text, whatever the cause, so a caller does not learn whether an ID exists in another organization. Two refusals say nothing about the agent and have their own code. At any isolation level but `READ COMMITTED` it is `25001` (`read_committed_required`), because a grant withdrawn after the transaction's first statement would still be seen there. A missing argument or a blank right is `22023`: `lock_live_assignment` reads a missing right as "any missionary".

Inner text written for a person does not serve an agent as it is, for two reasons:

- **The context carries the owner's whole authority.** For the agent, only the named right is proved. Inner text that proves a second right from the context, or reads the administrator flag, proves it for the owner alone: `tenant_guard.require_file_right` and `tenant_guard.lock_live_assignment` do so. Ask `lock_live_agent` for the second right where it is really needed, or do not use that text for an agent.
- **The context does not name the agent.** Inner text that writes the audit log from it records the owner as if they had acted, which [ADR-0240](../../adr/0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md), section 5, forbids. An agent's command calls `private.name_agent_for_audit` first; see "Who acted, in the audit log".

It gives the same answer as the resolver, with two exceptions:

- A right that the deployed registry does not know. Stored for the agent or held by the owner, such a right empties the resolver's whole ceiling, while the database judges only the right it is asked about.
- A right that was taken off `authz.agent_capabilities()`. The database refuses it at once. The resolver does not read that list, so a caller that shows its answer must leave such a right out.

It proves authority and not the credential, which `tenant_guard.begin_agent_command` proves. Work that has committed is not undone when its agent is stopped.

### Prove an agent's token

`tenant_guard.begin_agent_command(p_tenant_id, p_access_digest, p_address, p_capability)` opens every agent's entry (`20270357366430`). The [two report reads](#let-an-agent-read) use this proof. The database can issue a token from a request that [a person allowed](#allow-refuse-and-end-a-program). No page or public endpoint calls the commands yet. The server passes the SHA-256 digest of the token it received and the address the request came to.

| Table                                | What a row is                                                                                                                                                                |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `authz.agent_authorization_requests` | the person, session, program and decision. An allowed request holds a code digest, challenge, grant and expiry. Its ID becomes the connection ID                             |
| `authz.agent_connections`            | what a person allowed one program to do as one agent: one Legal Entity, a list of rights (the scope), one web address, the agent's epoch, an end. Ending it ends every token |
| `authz.agent_tokens`                 | the two digests of one issue, their ends, refresh use, all-tries count and refused-tries count. Its `id` is `audit_logs.token_id`                                            |

- **It proves**, in the transaction that does the work: `lock_live_agent` for the agent, its owner, the organization and the right; the connection, locked `FOR SHARE`; the token's end; that the right is in the scope; that the owner may still act in the connection's Legal Entity; and the address. The answer carries the owner's `command_context`, the agent, the connection, the token and the Legal Entity. The entity is the connection's and never the request's. An entry calls the opening once in a transaction.
- **Whether a connection has ended** is answered by `private.agent_connection_state` alone: `ended_at` is only one of its ends. The others are its expiry, a stop of its agent and expiry of its unused refresh token. A connection with no token has no idle end.
- **The address** is the main address of the organization's default Site while that name is active (`private.agent_home_address`). It is compared and not locked. `host_generation` tells a name that was released and claimed again from the old one.
- **A refusal is an answer**, because an error would take its audit row along. `credential` stands for everything about the token, the agent, its owner, the organization and the address; `right` says that all of that was live and only the right, or the owner's place in the Legal Entity, is missing; `busy` says that the agent has 2 requests under way or the organization 5. The exact cause stands in the audit row `agent_request_refused` only. An unknown token and `busy` leave no row. The places count requests that have passed the proof: one that still waits for a person's command holds none.
- **A token that has ended or expired is refused before any lock**, by its own end and its connection's `end_cause` and `expires_at`. It waits for nobody's command and holds no row. A stopped agent goes through the whole proof, because its cause has a later place in the order.
- **Only the refusal of `lock_live_agent` is turned into an answer.** Any other error stays an error, such as a missing grant, an isolation level other than `READ COMMITTED` (`25001`) or a blank right (`22023`). A request that carries a signed-in person or an assignment is refused with `42501`.
- **Lock order:** the three queues, the organization's status, the organization, the owner's membership, the agent, the connection. Whoever ends a connection first takes `private.hold_agent_work`, then the organization and then the connection.

### Exchange and revoke an agent's credentials

The server sends only digests to `exchange_agent_code`, `exchange_agent_refresh` and `end_agent_connection_by_token` (`20270357366450`). The public SQL wrappers find the organization by digest. The guard counts a try by updating the presented row before any queue. A separate read after that update sees a connection created by a competing code exchange. Reuse of a refresh token ends the whole live connection, even for a malformed request or a program that has lost a right. Reuse of a code ends it only with the program, redirect and challenge the code was made for: a code can leak from a browser's history, and [OAuth 2.1](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1-15#section-7.5.2) forbids ending tokens for one shown with other parameters. The program can also revoke with either token, including a used refresh token.

For issue, at least one right must pass `lock_live_agent`. The owner must still hold the entity and the address and generation must still match. A suspended organization and a refresh past the limit are told to wait, but only at the connection's own address: anywhere else the answer is the one an unknown credential gets. A refusal consumes no credential. Every use of a known credential counts toward the 20-try rate limit (`tries`, `tries_since`), also one that succeeds. Refused tries are counted apart (`refused_tries`, and `refused_tries_since` for tokens, `20270357366685`): the first 20 refusals each leave an `agent_request_refused` row, the 21st records `agent_refresh_limit_reached`, and later refusals leave no row of their own, while ending a connection is always recorded. For a refresh token, both counts restart after an hour from their own window start and pass to the successor token across rotation. A code's counts never restart. Before issue, the request ID identifies the credential in the audit log.

Access lasts 30 minutes, including after rotation. An unused refresh token expires after 35 days. Both stop at the connection's 90-day end. `trim_agent_credentials` skips locked rows and preserves connections. It can remove unconnected requests a day after expiry and a connection's requests and tokens 90 days after its original expiry. The job `dispatch-recovery-scan` calls it with 500 rows at a time.

### Let an agent read

The database supports two reads for agents (`20270357366440`). One returns the accounting report and the other identifies what a report may be missing. They are the registry's two entries with `agents.open` (`packages/api/src/command-registry/accounting.ts`). [The endpoint](#answer-a-program-over-mcp) is their only way out of Core.

- **`packages/api/src/agents/database.ts` is the only way in.** It hashes the token, asks `public.take_agent_request` and then `public.agent_read_accounting_report` or `public.agent_read_accounting_report_gaps`. Neither the token nor its digest stands in an error or a log. A call that nobody answers is given up after 6 seconds and ends as the module's one error. The OAuth paths below call its exchanges, the endpoint its reads.
- **The agent gets what its owner would get, without the names people typed.** Each entry runs the same inner function as the person's read, for the connection's Legal Entity, and the server turns the row into the answer with the same functions. `agents.answer` in the registry then drops the names of accounts, funds and designations: a name can say who a protected worker is, and no accepted rule lets such text go to an agent. IDs, types and account numbers stay. `agents.leftOut` says so to the program, and a test fails when an open entry could answer with free text. An input that names the Legal Entity is refused before the call.
- **An agent may ask 60 times in a minute** (`private.agent_request_counts`). A token that is live at its own address and every other known token of the agent are counted apart, so whoever keeps sending an ended token can't hold back the agent that works. A full count of live requests answers with the seconds to wait. A full count of other requests answers `credential`, as an unknown token does, so nobody learns that a token exists. The first request past a full minute's 60 leaves one audit row, `agent_request_limited`; how many more came isn't recorded. The minute is a fixed window, so 60 requests at its end and 60 more just after it are all admitted. An agent's first request of each kind waits, 2 seconds at most, only while a command is changing or stopping this agent. The limit is on top of the proof and never replaces it: `admitted` says nothing about the token.
- **Each of the two calls ends after 5 seconds**, and after 2 seconds of waiting for one lock. The read holds its owner's membership and its organization while it runs, and a person's command waits for them. A read that passes 5 seconds is answered `too_long` with the name of the read, and a lock that was not free `busy`, both without an audit row.

A new read for agents needs an entry in the registry that is open to them, a guard-owned entry with its right in its own text, a wrapper in `AGENT_TOKEN_READERS` with its limits, a function in that module and a tool in `packages/api/src/agent-endpoint/tools.ts`. One that needs a right other than `accounting.view` also needs a proof of its own for the list of tools.

### Make, limit and stop an agent

Four commands, each with a wrapper in `public` that signed-in people call (`20270357365578`). All need `people.manage_members`. The admin app's handlers under `/api/admin/agents` call them for [the agents page](#the-pages-for-agents).

| Command            | What it does                                                                      | Fresh proof | Who                                   |
| ------------------ | --------------------------------------------------------------------------------- | ----------- | ------------------------------------- |
| `make_agent`       | makes an agent owned by the caller's present assignment, with a name and rights   | yes         | an administrator                      |
| `set_agent_rights` | replaces the whole set of rights and their one end; an empty set is allowed       | yes         | only the assignment that owns it      |
| `stop_agent`       | stops an agent for good and raises its epoch; a reason is optional                | no          | any administrator of the organization |
| `list_agents`      | shows every agent, live ones first, 50 at a time, with `next` as the key to go on | no          | any administrator of the organization |

- **The rights an agent may have** are a short list, `authz.agent_capabilities()`, today only `accounting.view`. `packages/auth/capabilities/agent-capabilities.ts` holds the same list and a test compares the two. To add a right, change both and check it against what [ADR-0240](../../adr/0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md) keeps for people, which `tests/unit/acceptance/issue-669/agent-capabilities.acceptance.test.ts` names. ADR-0240 also keeps bulk export of personal data for people, and the test cannot see that, because an export has no right of its own: `admin.reports.view` opens the CRM report's CSV download, and `imports.prepare` the download of a file's rows. Before a right goes on the list, check which downloads it opens. To take one away from every agent at once, change the list: the stored grants can stay.
- **An owner lends only what they hold at that moment.** What they lose later, the agent loses too, because every use asks again.
- **An organization has at most 50 live agents**, and no two of them share a name, whatever the case of its letters, its spacing or characters in it that show nothing.
- **`updated_at` is the version** that `set_agent_rights` compares. An old one is refused with `40001`.
- **Stopping is final.** A trigger refuses to switch an agent on again, for every role. Make a new agent instead. The stopped one stays in the list with when and why: `person`, `owner_left` or `owner_changed`.
- **An agent ends with its owner.** The trigger `authz_memberships_stop_agents` stops the live agents of a membership that ends or stops being an administrator's, in the same transaction, whichever command makes the change, and records each in the audit log. A new writer of memberships needs no code for this, but gets a case in `agent-owner-ends.realstack.acceptance.test.ts`, which knows them all.
- **Refusals carry a hint** (`AGENT_NAME_TAKEN`, `AGENT_RIGHT_NOT_HELD` and so on) for the page to choose its words by.

### Allow, refuse and end a program

Eight commands, each with a wrapper in `public` that signed-in people call (`20270357366659`). All need `people.manage_members`. The admin app's handlers under `/api/admin/agents` call them for [the two pages](#the-pages-for-agents).

| Command                   | What it does                                                                                        | Fresh proof | Who                                                                 |
| ------------------------- | --------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------- |
| `start_agent_connection`  | keeps what a program asks for, 15 minutes                                                           | no          | an administrator                                                    |
| `check_agent_client`      | keeps, once, what the program calls itself                                                          | no          | the person who began the request, in that session                   |
| `allow_agent_connection`  | allows it as one agent, for one Legal Entity and named rights, and keeps a code's digest 60 seconds | yes         | that person and session, for an agent their present assignment owns |
| `refuse_agent_connection` | ends the request                                                                                    | no          | that person and session                                             |
| `end_agent_connection`    | ends one connection for good                                                                        | no          | any administrator of the organization                               |
| `end_program_connections` | ends every connection of one program and every code it could still use                              | no          | any administrator of the organization                               |
| `stop_all_agents`         | stops every live agent, each as `stop_agent` does                                                   | no          | any administrator of the organization                               |
| `list_agent_connections`  | shows up to 100 connections for one agent, live first, then those that ended in the last 90 days    | no          | any administrator of the organization                               |

- **The caller chooses a fresh UUID for each new request** and uses it again on reload. Changing any value, person or session for an existing request gives the same `P0002` answer as an existing request ID from another organization. After `trim_agent_credentials` removes the request, Start still refuses an ID kept by a connection in the same organization. A connection kept only by another organization is invisible to Start. If the caller recycles that ID, Exchange stops at the unique constraint (`23505`) without issuing a token or recording a refusal. The other connection stays unchanged.
- **The 15 minutes include time spent waiting for locks.** If a request has expired by the time Allow or Refuse would record a decision, the command leaves it undecided and raises an error with the hint `AGENT_REQUEST_OVER`. A code lasts 60 seconds from approval. Repeating a refusal returns the original answer even after the deadline.
- **What the page showed is what is allowed, or nothing is.** `p_capabilities` must be exactly the rights the program asked for that the agent was given, its owner holds and `authz.agent_capabilities()` names at that moment. Rights that grew between the page and the click are refused with `AGENT_RIGHT_NOT_USABLE`, and the page loads again.
- **At most 5 live connections for one agent**, counted with the open codes, and 20 requests an hour for one assignment. A code is open while its minute runs, nobody has used it, its agent lives and the organization still has the web address it was made for.
- **The program's name is a claim.** An administrator can call `check_agent_client` directly. The name gives no right, and the program's host stands beside it in the answer, the list and the audit row. The built-in command line uses `asym` as its ID and host. Every other program needs an HTTPS address with a host name on the usual port.
- **The list sorts each group by creation time, newest first.** If more than 100 connections qualify, `has_more` is true and the list omits the oldest ended connections.
- **The list and `end_agent_connection` name what ended a connection first**: its 90 days, the stop of its agent or 35 days without a refresh. If two fall on the same instant, the one listed first here counts. Both ask `private.first_agent_connection_end`. `private.agent_connection_state` stops at the first end it finds, which is enough for a proof.
- **Until Core has read the program's document, nobody has checked its redirect address.** `refuse_agent_connection` then answers no address, and the browser stays on Core ([RFC 6749, section 4.1.2.1](https://datatracker.ietf.org/doc/html/rfc6749#section-4.1.2.1)).
- **Lock order:** the person's own request, the queue `agent_work`, the organization, the person's membership, the agent, the connections. Nobody who holds the queue waits for a request. `end_program_connections` therefore looks for new codes a second time with `NOWAIT`; when a program uses one at that instant the command ends with `55P03`, and the person presses again.
- **`end_program_connections` also ends a code whose web address is away**, because the address can come back within the minute with the same generation. The answer doesn't count that code. The audit row does, as `codes_of_lost_address`. A code of a stopped agent stays as it is: nobody can ever use it.
- **A lost web address ends its connections for good.** Three triggers on `public.site_domains` and `public.sites` compare each live connection with `private.agent_home_address` and close those made for another host or generation, in the transaction of the change, with the cause `address_lost`. They take no queue, because they run with the address locked.
- **Refusals carry a hint:** `AGENT_REQUEST_LIMIT`, `AGENT_REQUEST_OVER`, `AGENT_PROGRAM_UNREAD`, `AGENT_NOT_YOURS`, `AGENT_STOPPED`, `AGENT_ADDRESS_CHANGED`, `AGENT_ENTITY_NOT_HELD`, `AGENT_RIGHT_NOT_USABLE`, `AGENT_CONNECTION_LIMIT`.

### Connect a program over OAuth

A program connects on Core's own admin name, never on an organization's name (`packages/api/src/oauth`, [ADR-0240](../../adr/0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md)). `AGENT_CONNECTIONS_ENABLED` opens it and is off by default.

| Path                                          | Who calls it | With the setting off                                                  |
| --------------------------------------------- | ------------ | --------------------------------------------------------------------- |
| `GET /.well-known/oauth-authorization-server` | the program  | 404                                                                   |
| `GET /oauth/authorize`                        | the person   | 404 after sign-in, with a page that says so                           |
| `POST /oauth/token`                           | the program  | 503 for an hour. A used code or refresh token still ends a connection |
| `POST /oauth/revoke`                          | the program  | works                                                                 |

- **`/oauth/authorize` asks the person to sign in and brings the whole request back.** It finds the organization by the address in `resource` and sends the person to that organization's page only if they are staff there. Someone with several organizations is not asked to choose. Core never sends a browser to the program's address from here, because nobody has checked it yet.
- **The three other paths ignore a person's session.** The proxy takes the cookies off before the sign-in layer sees the request.
- **The page's handlers** read the program's request again from its query, on the server. `connections/start` keeps it and reads the program's document. `connections/allow` makes the code, stores its digest and returns the address to go to: the code is in that answer and nowhere else. Starting and allowing stop with the setting. Refusing, disconnecting and stopping don't.
- **Answers to a program:** `invalid_grant` (400) means connect again, and `invalid_scope` (400) that the agent can use none of its rights now. `temporarily_unavailable` asks to try again and names the seconds to wait in `Retry-After`: 429 past 20 tries with a refresh token, 503 when the organization is suspended, a lock is not free, the database doesn't answer or the setting is off. A code past 20 tries is over (`invalid_grant`).
- **A lost answer can cost the connection.** If the database exchanged a credential and its answer got lost, the next try shows a used one, and that ends the connection. The person connects the program again. There is no grace, because Core can't tell this from a stolen credential.
- **It works only while `CORE_SERVE_UNDER_PATHS` is off.** With it on, the admin app lives under `/admin` and the paths that programs know are gone, so nothing can be connected, renewed or revoked by a program. Stopping and disconnecting on the page still work.
- **Core tells the program's server nothing about itself.** The document is asked for with four fixed headers. Sentry adds its trace headers to no request of the admin server (`tracePropagationTargets: []`).

### Answer a program over MCP

A connected program reads on the organization's own address, never on Core's (`packages/api/src/agent-endpoint`, [ADR-0240](../../adr/0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md)). The donor app serves three paths, only on an active website name of an organization, and only while `AGENT_CONNECTIONS_ENABLED` is on. Everywhere else they are 404. The proxy looks at the name alone. The database takes tokens at one name only, the main address of the active default Site (`private.agent_home_address`), so at any other website name the paths answer but no program can connect or read.

| Path                                                | What it answers                                                                          |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `POST /api/mcp`                                     | the endpoint: which reads there are, and a read. It keeps no session and opens no stream |
| `GET /.well-known/oauth-protected-resource/api/mcp` | where a program connects for this address: Core's admin name, and the rights it can ask  |
| `GET /.well-known/oauth-protected-resource`         | the same for the whole site                                                              |

- **The person gives the program one address**, `https://<the organization's name>/api/mcp`. The program finds the rest from the 401 it gets.
- **Every request that can be read is counted and proved, also one that reads nothing.** A text that isn't one JSON-RPC request, or a version Core doesn't speak, is refused before that, whoever asks. `take_agent_request` counts the rest, then the read or `agent_can_view_accounting` proves the token. The database compares the address, so a token is worth nothing at another organization's name.
- **It speaks MCP `2026-07-28`** and, for programs that still begin with `initialize`, `2025-11-25` and `2025-06-18`. A request of the newest version states its version and method in headers too, and is refused when they differ from its text. It must also say what the program can do (`clientCapabilities`), as MCP requires.
- **Tools:** `accounting_report_read` and `accounting_report_gaps_read`. Their schemas and descriptions come from the registry. Every tool takes `fields`, which keeps only the named fields. A read with lists also takes `limit` (100 rows of each list, 500 at most) and `cursor`. Amounts are in cents, and both answers name the currency of the books. Questions are strict: an argument that isn’t in the schema is refused. Answers can gain fields in any release, so the published answer schemas allow fields they don’t name, and a program that kept an older list of tools goes on working. Leave out what you don’t know. Core still checks each of its own answers against the exact schema before it sends it. Asked about a month before the books, the gaps read refuses with `before_opening` and the day they start.
- **A page belongs to one answer.** The cursor holds a digest of the question, of the `fields` asked for and of the whole answer. When the books change between two pages, or the program asks for other fields, the next one is refused with `report_changed`, so a program never adds up rows of two different reports. Only `limit` may change.
- **What went wrong is a status when it concerns the connection, and an answer when it concerns the read:** 401 connect again, 403 the right is gone, 429 with `Retry-After`, 503. A refused read is a tool answer with `isError` and a code under `_meta["al.asymmetric/refusal"]`. Three cases depend on the request. Past the limit of 60 a minute a read gets the code `wait` with the seconds to wait, and every other request, also a call with wrong arguments, gets 429. While other requests of the agent or its organization keep Core busy, a read gets the code `busy` with 2 seconds, and every other request gets 503 with `Retry-After: 2`. Without the right a read gets 403, `tools/list` gets an empty list, and the requests that only open or check the connection still get their answer.
- **A person's session means nothing here.** The proxy takes the cookies off, and lets the `Authorization` header through on `/api/mcp` alone. A request from a page of another site (`Origin`) is 403, so programs that run in a browser can't connect yet.
- **The donor app directs a program to the admin app for sign-in.** Set `AGENT_CONNECTIONS_ISSUER` on donor to the admin app’s `NEXT_PUBLIC_APP_URL` for the same environment. Core takes only one of its own admin origins, written without a slash at the end. While the value is missing or anything else, all three paths return 404 and the donor app still builds and runs. For Production, `scripts/verify/vercel-production-readiness.mjs` takes only `https://admin.asymmetric.al` when connections are on. It also stops when `AGENT_CONNECTIONS_ENABLED` differs between admin and donor, or is neither `true` nor `false`.
- **Not built:** commands, search for tools, resources, prompts, asking the person during a call, and tasks.

### Read from a command line

`packages/cli` holds `asym`, a program for agents that work in a shell. It talks to `/api/mcp` like any other program, so it can do nothing more than they can. Build one file for Node with `bun run --cwd packages/cli bundle`, or run it from the source with `bun packages/cli/src/bin.ts`. It is not published anywhere yet.

- **`asym auth login --address <the organization's name>`** connects as the client `asym`. It listens on `127.0.0.1` for the answer, writes the page to open on stderr and waits, 5 minutes unless `--wait` says otherwise. It never opens a browser itself. A second sign-in ends the first connection, and says `earlierConnection: "still_open"` when Core didn't confirm that. When it can't keep a new connection, it tries to end that one at Core too, and its message says when that failed. A connection that stayed open is ended in Mission Control, under Agents.
- **The tokens lie in `~/.config/asym`** (`XDG_CONFIG_HOME` or `ASYM_CONFIG_DIR` moves it), in one file for each address that only this user can read. Commands that start together renew them once, because a refresh token that is used twice ends the connection. `asym auth logout` ends it at Core before it forgets it. Only one command at a time changes a file: it holds a lock on `<address>.lock` beside it, which the operating system releases when the command ends, also when it is killed. The others wait up to 30 seconds and then stop with exit 40. `asym auth login` checks the lock before it names the page to open. If it can’t get the lock again after the person allowed the connection, it ends that connection and stops with exit 1. The lock file is empty and stays after a sign-out, so its name still shows the address. Delete it only when no `asym` command runs.
- **It never asks a question.** Answers are JSON on stdout. A problem is one line of JSON on stderr, the last one, with `message`, `code`, `suggestion` and, when waiting helps, `retryAfterSeconds`.
- **Exit codes** (ADR-0240, section 4): 0 done, 2 a wrong command or option, 10 connect again, 12 not allowed, 15 a person has to approve, 20 not found, 30 the data changed in between, 40 try again later. 1 is anything nobody planned for.
- **Its commands come from the registry.** `packages/cli/src/published.generated.json` is written from what the endpoint offers, and a test fails when they differ. Renew it with `bunx vitest run --update=all tests/unit/packages/cli/published.test.ts`. `asym --help`, `asym schema <command>` and `asym tools search <words>` read it.
- **`--dry-run`** checks the options and shows the request without sending it. **`--idempotency-key`** is refused, because every command only reads. The program refuses to start when a command in that file changes something, so whoever offers the first one builds both.
- **Not built:** sign-in on a computer without a browser (device flow), a `SKILL.md` and `llms.txt`.

### The pages for agents

Both need `people.manage_members`; anyone else reads whom to ask.

| Page                       | What a person does there                                                                                          |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `/settings/agents`         | makes an agent, changes its rights and their end, stops one or all, and sees and disconnects the programs of each |
| `/settings/agents/connect` | sees which program asks, picks the agent and the Legal Entity, and allows or refuses. `/oauth/authorize` opens it |

- **With the setting off nobody can make an agent.** Changing rights, stopping and disconnecting still work.
- **Administration shows the entry "Agents"** once connecting is on, the organization has an agent, or the list can't be read. It is not in the side navigation yet.
- **The consent page puts the program's host first.** The name the program gives itself stands alone under words that say Core can't check it, so neither its writing direction nor a quotation mark in it can change the words around it. Core's own command line (`asym`) has no web address, so the page says that Core can't check that it is the real one.
- **The code goes from the answer straight to the browser's address.** The page never shows it and never puts it in a link. The page is not cached, sends no referrer and can't be framed (`apps/admin/next.config.ts`).
- **A right needs words of its own** in `apps/admin/app/(app)/settings/agents/agent-text.ts` before agents may have it. A test fails without them.

### Who acted, in the audit log

`public.audit_logs` has `acted_by_agent` (the service account), `token_id` (the id of its credential, never the credential) and `human_owner_id` (the login of the person it acted for). A person who makes, changes or stops an agent, or allows or ends a program, acts as themselves (`agent_made`, `agent_rights_changed`, `agent_stopped`, `agent_connection_allowed`, `agent_program_ended`, `agents_all_stopped`), so all three stay empty there. They have no foreign key, like `user_id`, so the record outlives the account. No signed-in person can read them directly. Migration `20270357365410` limits direct reads to six columns of gift history.

Only the trigger `audit_logs_fill_agent` writes them (`20270357366420`), so the commands that write the audit log need no change:

- `private.name_agent_for_audit(agent, token, owner's login)` names the agent for the rest of the transaction. The proof, request counter, exchanges and revocation call it. Call it outside a nested block: one that is rolled back takes the names with it.
- While an agent is named, every audit row of the transaction gets the three values, whatever the row says. A row of another organization, or of none, is refused with `42501`.
- With no agent named the three are emptied, so nobody can name an agent by hand.
- `user_id` stays the owner's login. A rule that needs two people therefore counts an agent and its owner as one.
- A restore that loads audit rows into a database where the trigger exists would empty them. Load them before the trigger, as a full `pg_dump` does, or with `session_replication_role = replica`.

### What is still open

- The keys on `authz.memberships` and `public.tenants` are `ON DELETE RESTRICT`. While an account exists, its owner's membership and its organization cannot be deleted, and neither can the membership of anyone who gave it a right. Erasing a person and closing an account delete memberships ([ADR-0239](../../adr/0239-tenant-erasure-is-distinct-from-account-closure.md)). Neither command is built. They must first remove the agents the person owns, and decide what happens to rights that person gave to other people's agents.
- An agent's connection is kept as evidence of what a person allowed. It holds its agent, its Legal Entity and the membership of the person who allowed it, and a token holds its connection, all `ON DELETE RESTRICT`. If these rows ever go, the order is tokens, connections, authorization requests, the agent, then the membership and the entity. The erasure policy for this evidence is undecided. Credential cleanup can remove expired requests and tokens under the limits above. It keeps the connections.
- A stopped agent counts too: it keeps its owner's membership and its organization from being deleted.
- No agent can connect or read: `AGENT_CONNECTIONS_ENABLED` is off everywhere. Before it is switched on, connect the programs people will use (such as Codex, Cursor, VS Code and ChatGPT) on development. The tests use the official MCP library as the program.
- No command takes a lost web address out of use, and none changes a main address once it is set. Whoever builds one takes `private.hold_agent_work` first; the triggers then end the connections.

## Key files

- `supabase/migrations/20260226113000_authz_memberships_foundation.sql`
- `packages/auth/permissions.ts`
- `packages/auth/context.ts`
- `packages/auth/middleware.ts`
- `packages/auth/principal/` (the resolver; `packages/api/src/principal/` re-exports it), `supabase/migrations/20261025120700_current_user_assignments_rpc.sql` and `supabase/migrations/20261117160000_membership_lifecycle_and_tenant_admin_flag.sql`
- `packages/auth/capabilities/` and `supabase/migrations/20261117160100_assignment_capability_function.sql`
- `packages/api/src/principal/service-account.ts`, `packages/auth/capabilities/agent-capabilities.ts`, `supabase/migrations/20270357363150_al2310_service_accounts.sql`, `supabase/migrations/20270357364365_al2311_live_agent.sql`, `supabase/migrations/20270357365578_al2310_make_limit_stop_agents.sql`, `supabase/migrations/20270357366430_al2898_begin_agent_command.sql`, `supabase/migrations/20270357366440_al2898_agent_reads.sql`, `supabase/migrations/20270357366450_al2898_agent_exchanges.sql`, `supabase/migrations/20270357366659_al2898_agent_consent_commands.sql`, `supabase/migrations/20270357366685_al2898_refusal_count.sql` and `supabase/migrations/20270357366767_al2898_agent_endpoint_proof.sql`
