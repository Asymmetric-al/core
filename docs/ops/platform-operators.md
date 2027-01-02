# Platform operators

A platform operator is a person who may run platform commands: the commands that cross organizations or act before one exists (plan 5.4 of [the CRM, CMS and database plan](../audits/core-crm-cms-database-target-architecture.md)). Operators are a list, not a membership role. AL-2675 (WP2c) builds the list and the check; WP3 and WP10 add the commands that use it.

## The list and the check

- The list is `authz.platform_operators`. Row security is forced, it has no policy, and signed-in, anonymous and service users hold no privilege on it. Only its owner reads it, inside the database functions below.
- Every platform command starts with one shared check, `platform.require_operator()`. It refuses a request with no signed-in caller, a caller who is not on the list, and a session that did not pass a second factor (the token's `aal` claim is not `aal2`). It reads the caller and the claims through the guard's helpers and names nothing in `auth` ([tenant guard, "Platform commands"](../security/tenant-guard.md#platform-commands)).
- `public.platform_operator_session()` runs the shared check alone and returns the operator's login id. Server code that acts for an operator outside the database calls it on the operator's own token first: the assistant runtime's platform gates (`withPlatformOperation(…, { platformOperator: true })`, and `isPlatformOperator()` in the handler context), and later the Auth admin module (plan 5.5). The operator area calls it on Core's server, on the operator's own session, and shows the area as verified only when it returns the operator's own id.
- `public.caller_is_platform_operator()` answers whether the signed-in caller is on the list. It never raises and does not ask for the second factor. The admin proxy and the operator page both use it to admit the operator area (`/operator`, WP2c part 2a): the proxy before the page renders, the page again before it renders anything.
- The second factor is TOTP, switched on in `supabase/config.toml` (`[auth.mfa.totp]`). An operator enrols a factor and passes the challenge in the operator area (WP2c, part 2).
- Two platform commands read for operators and write nothing (WP2c rest, `20261127035000`). `public.tenant_operators(uuid)` lists the platform operators who hold a live row in an organization, the people the assistant runtime's launch-permission grant accepts there; the launch-readiness settings' picker asks it through `GET /api/admin/eve/launch-readiness/operators`, on the caller's token, for an administrator of that organization who passes the shared check and holds a live staff row there, and only for the request's own organization while it is active. `public.platform_eve_history(integer)` returns the assistant runtime's changes recorded with no organization (a global kill switch or model-policy change), whoever made them, and never a row of an organization; the operator area shows them once the session is confirmed. Both refuse at the next call a person taken off the list.

## Adding or removing an operator

The list has one writer: `scripts/platform/operators.mjs`, which the release job's owner runs. There is no platform command, wrapper or screen for managing operators.

In the target project's dashboard, open **Authentication → Users**, search for the person's exact email, and copy the existing user's ID. The login must already exist in Auth; the script returns `P0002` if it cannot find it. From a Bash shell in the repository, run this sequence. At the hidden prompt paste the complete connection URL described below; do not put it in shell history, a file, or the audit reason.

```bash
(
  set -e
  set +x
  cd "$(git rev-parse --show-toplevel)"
  read -rsp 'Database connection URL: ' OPERATORS_DATABASE_URL; printf '\n'
  read -rp 'Expected project ref (empty for local): ' OPERATORS_SUPABASE_PROJECT_REF
  export OPERATORS_DATABASE_URL OPERATORS_SUPABASE_PROJECT_REF
  read -rp 'Existing Auth user ID: ' login
  read -rp 'Your name: ' actor
  read -rp 'Reason for adding this operator: ' reason
  node scripts/platform/operators.mjs add --user "$login" --actor "$actor" --reason "$reason"
  node scripts/platform/operators.mjs list
)
```

For reference only, this is the shell form of a hosted URL with **dummy values**:

```bash
OPERATORS_DATABASE_URL='postgresql://postgres.PROJECT_REF:pa%40ss%23word@POOLER_HOST:5432/postgres?sslmode=verify-full&sslrootcert=/absolute/path/project-ca.crt'
```

Single quotes protect `&` from the shell. The password belongs in the URL: the script starts `psql` with `--no-password`, so a URL without one fails at once instead of waiting for a prompt. Percent-encode password characters inside the URL (`@` → `%40`, `#` → `%23`). At the hidden prompt paste the actual URL **without surrounding quotes**. Use the absolute path of a readable PEM file containing the project's one valid CA certificate from Database settings; `sslrootcert=system` is refused.

For removal, use `remove` instead of `add`, with the reason for removal. The subshell discards the variables when it exits.

Install `psql` 16 or later on the machine running the script. It reads two environment variables. Their values never print.

| Variable                         | What                                                                                                                                      |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `OPERATORS_DATABASE_URL`         | The local `postgres` connection, or the hosted session pooler with `sslmode=verify-full` and the project's CA file                        |
| `OPERATORS_SUPABASE_PROJECT_REF` | Only for a hosted address: the project the address must name. The script refuses an address that does not name this project as `postgres` |

It connects as the release job does ([release job](release-job.md)): a hosted address passes the release job's one address check, `assertDatabaseTarget`, and anything else must be on this machine (`isLoopbackDatabaseUrl`). `psql` starts through the shared runner (`scripts/lib/psql.mjs`), and the person, the actor and the reason reach it as environment variables, never in its arguments or the SQL text.

The hosted URL itself must contain exactly one `sslmode=verify-full` and `sslrootcert` pointing to the readable project CA file. `sslmode=require`, repeated modes and ambient TLS settings do not satisfy this rule. For a hosted project, copy its **session pooler** address from Connect and use the CA certificate downloaded from Database Settings. The URL has this shape: `postgresql://postgres.PROJECT_REF:PASSWORD@POOLER_HOST:5432/postgres?sslmode=verify-full&sslrootcert=/absolute/path/to/project-ca.crt`. Use placeholders only in documentation. The default direct host is IPv6-only; the pooler works over IPv4 without buying the IPv4 add-on. Do not enable paid add-ons for this procedure. TOTP is included; leave phone factors off.

Each writer locks the list against other writers in its transaction; `list` reads without taking that lock:

- `add` puts the login on the list. `remove` takes it off.
- Each change writes one row in `audit_logs` with no tenant: `action` is `platform_operator_added` or `platform_operator_removed`, `resource_id` is the login id, and `details` names the actor and the reason.
- Running either again changes nothing, writes nothing, and says so (`"changed": false`).
- `remove` refuses to take the last operator off the list. Add the new operator first.

After adding an operator, check the person's memberships in every organization: a role change that committed before the addition stands, and from the addition on no tenant administrator can change or revoke that person's rows.

- A login on the list cannot be deleted from Auth until it is removed.

It prints one JSON line: the action, the login id, whether the list changed and how many operators it now holds. `list` prints the list as JSON.

## Proofs

- `tests/unit/acceptance/issue-2675/platform-operators.realstack.acceptance.test.ts` and `platform-operator-script.realstack.acceptance.test.ts` run in CI's `migrate` job, on a plain Postgres: the list's privileges, the read function, the shared check by the request's assurance claim, and the script.
- `tests/unit/acceptance/issue-2675/operator-reads.realstack.acceptance.test.ts` runs there too: the picker's list and the history with no organization, by the request's claims and headers, and their refusals.
- `node scripts/e2e/run-operator-mfa.mjs` proves the second factor on a running local Supabase stack, which CI's `migrate` job does not have: a password session at `aal1` is refused by the shared check, and passes after the operator enrols a TOTP factor and passes the challenge through the Auth API. With those real `aal1` and `aal2` sessions it also calls the two operator reads through the Data API, and their refusals. It reads the stack from `supabase status` (set `OPERATOR_MFA_SUPABASE_WORKDIR` for a stack started with `--workdir`) and fails, never skips, when it cannot. The Local Supabase Stack workflow (`.github/workflows/local-supabase.yml`) runs it.

## Owner steps for a hosted project

Each is the owner's, by hand, once per hosted project, and none runs in CI:

1. Switch on TOTP enrolment and verification in the project's Auth settings (Authentication, Multi-Factor). The repository's `supabase/config.toml` switches them on for local stacks only; `supabase config push` is not part of any job.
2. Add the first operator: the owner's own login, with the project's `postgres` connection in `OPERATORS_DATABASE_URL` and its ref in `OPERATORS_SUPABASE_PROJECT_REF`. While `CORE_SERVE_UNDER_PATHS=1`, add a person to the list only when they can enrol at once: this step waits with step 3, so that no operator is on the list without a verified factor.
3. Sign in on the operations address at `/operator`, set up an authenticator and pass the challenge. The area then says the session is verified with a second factor; until then every platform gate stays closed to that session. Do this at once after step 2: between adding a person to the list and their first enrolment, their password alone is enough to enrol. While `CORE_SERVE_UNDER_PATHS=1`, sign in at `/admin/login` on the operations address: there only sign-in, its callback, sign-out, the staff project's explicit list and `/admin/operator` answer without a front header, and every sign-in lands on `/admin/operator`, whatever `next` says ([ADR 0018](../../packages/auth/docs/adr/0018-operator-area-admission-and-mfa.md), decision 13).

## The operator area

`/operator` in Mission Control answers only on an operations address: a request that carries neither `x-asym-front-stamp` nor `x-asym-front-origin`, whose `host` (and `x-forwarded-host`, when present) equals an entry of `OPERATIONS_NAMES` after stripping ASCII spaces and tabs at both ends and lower-casing ASCII `A-Z` only ([environments, 5.9](environments.md#59-the-operator-areas-operations-address-operations_names)). Everywhere else, and inside any organization's address, it answers an empty `404`; with `CORE_SERVE_UNDER_PATHS=1` an unlisted host without a front header gets `403`. The admin proxy then reads the session: anonymous visitors go to sign-in, people who are not on the list get the same empty `404`, and only listed people reach the page, which checks the list again before it renders anything. No answer says whether a refused person is an operator.

An operator who belongs to no organization can sign in on Mission Control's ordinary sign-in page on an operations address: Mission Control has no page for them, so they are sent to `/operator` instead of "No access". They still set up or pass the second factor there. On any other address, or if the operator list cannot be read, they see "No access" as before ([ADR 0018](../../packages/auth/docs/adr/0018-operator-area-admission-and-mfa.md), decision 15).

In the area an operator:

- with no verified authenticator, sets one up: the page shows a QR code and the key (the key exists only in that screen, never on Core's servers, logs or tables) and asks for the current code. Verifying signs the person out on their other devices;
- with a verified authenticator but a session below `aal2`, enters the current code;
- at `aal2`, once the database has confirmed the operator session, sees the authenticators, can add another, and can remove one only while at least two remain. Removing the last authenticator is the release owner's, below. The same screen lists the changes recorded with no organization, newest first; a refused or failed read says so and is never shown as an empty list.

"Lost your authenticator?" tells the operator to ask the release owner, which is the only recovery the product offers; there are no recovery codes.

Supabase Auth's own factor API stays open to every signed-in person, so someone who is not on the list can enrol a factor directly; doing so admits them neither to `/operator` nor to `platform_operator_session()` (`operator-mfa.localstack.test.ts`, T5 row 5).

## Hosted prerequisites for the operator area

The coordinator's and the owner's, by hand, before the release that carries the operator area. None costs money: TOTP is free on every plan, and phone factors, the paid add-on, stay off.

- Each Supabase project (development, production): Authentication, Multi-Factor: TOTP enrolment on and verification on; phone and WebAuthn off; maximum enrolled factors 2 or more.
- The staff Vercel project: `OPERATIONS_NAMES` as bare `host[:port]` entries, no scheme, for Production and for the development environment; unset for Preview; redeploy after setting it. Any custom operations host outside the platform suffixes seeded in `private.reserved_domain_hosts` (`asymmetric.al`, `asymmetrical.org`, `vercel.app`, `supabase.co`, and RFC reserved TLDs) must also be inserted into `private.reserved_domain_hosts` by the database owner so SQL domain onboarding writers refuse it directly.

Without `OPERATIONS_NAMES` the area answers `404` everywhere (`403` to a request without a front header while `CORE_SERVE_UNDER_PATHS=1`); without TOTP the enrolment screen says two-step sign-in is switched off. Both fail closed.

## Organization lifecycle: provision, invite, suspend, reactivate, close

No screen lists organizations or changes an organization's status yet, and none provisions an organization or issues its first administrator's invitation. Until one is built, an operator uses the paths in this section.

| Step                         | Path                                                                        | Session it needs |
| ---------------------------- | --------------------------------------------------------------------------- | ---------------- |
| Provision                    | `POST /rest/v1/rpc/provision_tenant` on the project's Supabase origin       | API session      |
| Reissue the first invitation | `POST /rest/v1/rpc/issue_admin_invitation` on the project's Supabase origin | API session      |
| Hand the invitation over     | `POST /api/operator/core-handoff` on the operations address                 | Operator area    |
| Suspend, reactivate, close   | `POST /api/operator/tenants/{tenantId}/status` on the operations address    | Operator area    |
| Export after closing         | `POST /api/operator/offboarding-exports` on the operations address          | Operator area    |
| Change the status by API     | `POST /rest/v1/rpc/set_tenant_status` on the project's Supabase origin      | API session      |

### Before you start

- You are on the list, `authz.platform_operators`, and your session passed a TOTP challenge (`aal2`). Every command checks both at each call.
- Never change an organization with the database superuser, the service key or a direct `UPDATE`. That skips the operator check, the closure check and the audit row.
- Keep passwords, tokens, codes, invitation secrets and handoff links out of shell history, URLs you type, tickets, screenshots and logs.
- Confirm the project (development or production) and the organization's ID against the release inventory before each command. Get the ID from the provisioning answer or from [the lookup below](#check-the-result).
- Write each reason for the organization's own staff: those who may read its audit log can read the reason. Leave out personal details and incident notes.

### The two sessions

The operator area and Supabase Auth hold separate sessions. Verifying one does not raise the other.

**Operator area session**, for the `/api/operator/…` paths. Sign in at `/operator` on an operations address and enter the current code. Core's server sends the challenge and keeps the session in `HttpOnly` cookies, so neither the page nor the console can read the token. These paths read only those cookies: a bearer token alone gets `401`. They also need the browser's own `Origin`, so call them from the browser console of the verified `/operator` page. The request holds no secret:

```js
const response = await fetch("/api/operator/tenants/<organization ID>/status", {
  method: "POST",
  credentials: "same-origin",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ status: "suspended", reason: "<reason>" }),
});
console.log(response.status, await response.text());
```

While `CORE_SERVE_UNDER_PATHS=1`, the page is `/admin/operator` and each path starts with `/admin/api/operator/`.

**API session**, for the `/rest/v1/rpc/…` paths. Follow the [Recovery](#recovery) section's break-glass client rules and its steps 1 and 2: sign in with the password, then challenge and verify the TOTP factor. The verify response's `access_token` is the `aal2` token. The live staff assignment that section asks for is only for its step 4; the commands here do not need one. Send every call with these headers, and discard the token when you finish:

```text
apikey: <the project's publishable key>
Authorization: Bearer <the aal2 access token>
Content-Type: application/json
```

Before the first command, `POST /rest/v1/rpc/platform_operator_session` with `{}` must answer `{"operator_id":"<your own login ID>"}`. On a refusal, read `code` and `message` in the JSON answer rather than the HTTP status. An expired or malformed token is refused before the command runs: repeat the steps above. The operator refusals all carry `42501`:

| Message                                                                                        | Meaning                                                              |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `permission denied for function …`, or `platform: a platform command needs a signed-in caller` | The bearer token is missing, so the call ran as an anonymous visitor |
| `platform: the caller is not a platform operator`                                              | The login is not on the list                                         |
| `platform: a platform command needs a session verified with a second factor`                   | The token is `aal1`: pass the TOTP challenge                         |

### Provision an organization

`POST /rest/v1/rpc/provision_tenant` with an API session. Send every key; none has a default.

```json
{
  "p_provisioning_key": "<a key you choose and record>",
  "p_name": "<organization name>",
  "p_slug": "<slug>",
  "p_admin_email": "<first administrator's address>",
  "p_staff_role": "development",
  "p_reason": "<reason>",
  "p_tax_time_zone": "America/Chicago"
}
```

| Parameter            | Type   | Rule                                                                                                                 |
| -------------------- | ------ | -------------------------------------------------------------------------------------------------------------------- |
| `p_provisioning_key` | `text` | 1 to 200 characters, no space at either end. Record it before you send: it makes a retry safe                        |
| `p_name`             | `text` | 1 to 160 characters, no space at either end                                                                          |
| `p_slug`             | `text` | 1 to 63 lower-case letters, digits and hyphens; no hyphen at either end                                              |
| `p_admin_email`      | `text` | A valid address                                                                                                      |
| `p_staff_role`       | `text` | `finance`, `mobilizer`, `development`, `hr` or `member_care`; `null` means `development`                             |
| `p_reason`           | `text` | Required                                                                                                             |
| `p_tax_time_zone`    | `text` | The issuer's IANA zone, or `null`. Leaving the key out calls the six-argument form, which also leaves the zone unset |

The answer to a first run:

```json
{
  "tenant_id": "…",
  "site_id": "…",
  "home_id": "…",
  "legal_entity_id": "…",
  "fund_id": "…",
  "starter_fund_id": "…",
  "created": true,
  "invitation": {
    "invitation_id": "…",
    "tenant_id": "…",
    "selector": "…",
    "verifier": "…",
    "expires_at": "…",
    "staff_role": "development"
  }
}
```

One transaction creates the organization as `active`, with its United States legal entity in US dollars, two funds, approval policy, default Site, home record, brand and first administrator's invitation. It sends no mail and claims no website name. Record `tenant_id`, `invitation_id` and `expires_at`. `selector` and `verifier` are the invitation's secret: do not copy them anywhere. The handoff below does not need them.

| `code`  | Meaning                                                                                                                   |
| ------- | ------------------------------------------------------------------------------------------------------------------------- |
| `22023` | An input breaks a rule above; the message names it. Nothing was created                                                   |
| `23505` | `platform: the slug is taken`, or `platform: this provisioning key was used for a different request`. Nothing was created |
| `42501` | An operator refusal (above)                                                                                               |

**If the answer is lost**, send the same request with the same key. It answers `{"tenant_id":"…","created":false}` and writes nothing. It does not return the invitation again; reissue it as below.

After provisioning:

1. Hand the invitation over (next section). It expires after 24 hours.
2. If you sent no tax time zone, the new administrator sets it in Mission Control, **Administration → Payment accounts**, field **Tax time zone**. Until then no online gift posts ([release job](release-job.md#gift-dates-in-the-issuers-tax-time-zone-al-2671-fr-01-20270257010000-and-20270257020000)).
3. The default Site gets its content records from the next release's sweep ([release job](release-job.md#site-presentations-wp6-rest-pull-request-1)). Until then Web Studio cannot create its pages.
4. Attach the website name as [Organization website cutover](website-cutover.md) says.

### Invite the first administrator

Hand over the invitation that provisioning created. Verify the person first, through a channel you already trust. From the verified `/operator` page, send this to `POST /api/operator/core-handoff`, in the same form as the console call above:

```json
{
  "kind": "invitation",
  "tenantId": "<organization ID>",
  "targetId": "<invitation ID>",
  "email": "<invited address>"
}
```

It answers `201` with `{"url":"…"}`. Clear the console afterwards. Give the whole link, with the part after `#`, to that person in private. It works for 15 minutes, or until the invitation expires if that is sooner; sending the request again replaces the earlier link. [Organization website cutover](website-cutover.md#first-administrator-and-pre-mail-recovery) has the handling rules and the `recovery` kind.

| Answer       | Meaning                                                                                                                                                                                                                                                                                                                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`        | A field is missing, extra or malformed                                                                                                                                                                                                                                                                                                               |
| `401`, `403` | The session or the `Origin` is refused, or `Handoff refused.`: the organization is not active, already has a live administrator or was not provisioned by the command, the invitation is not the live one or has under a minute left, the email is not the invited address, or the project has no staff sign-in name in `private.core_surface_hosts` |
| `409`        | Another link for that address is being issued. Wait, then try again                                                                                                                                                                                                                                                                                  |
| `503`        | Auth or the database did not answer as expected. Try again                                                                                                                                                                                                                                                                                           |

**Reissue the invitation** when it expired, or when provisioning answered `"created": false`. With an API session, `POST /rest/v1/rpc/issue_admin_invitation`:

```json
{
  "p_tenant_id": "<organization ID>",
  "p_email": "<first administrator's address>",
  "p_staff_role": "development",
  "p_reason": "<reason>"
}
```

`p_tenant_id` is a `uuid`; the rest are `text`, with the rules above. It revokes every earlier first-administrator invitation of that organization and answers the same `invitation` object as provisioning, valid for 24 hours. It sends no mail. Hand over the new `invitation_id`.

| `code`  | Meaning                                                                                                                                                 |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `22004` | `p_tenant_id` is `null`                                                                                                                                 |
| `22023` | The email, staff role or reason is refused                                                                                                              |
| `42501` | `Organization already has a live administrator`: that administrator invites everyone else, in Mission Control. Any other message is an operator refusal |
| `55000` | The organization is suspended or closed                                                                                                                 |
| `P0002` | No organization has that ID                                                                                                                             |

### Change the status

Suspending, reactivating and closing are one command. From the verified `/operator` page, send this to `POST /api/operator/tenants/{tenantId}/status`:

```json
{ "status": "suspended", "reason": "<1 to 500 characters>" }
```

`status` is `active`, `suspended` or `closed`. It answers `200`:

```json
{
  "tenantId": "…",
  "previousStatus": "active",
  "status": "suspended",
  "changed": true,
  "updatedAt": "…"
}
```

Sending the status the organization already has answers `"changed": false` and writes nothing. If a `suspended` or `active` answer is lost, you can read the status or retry the same request; for `closed`, read the status first before retrying so an earlier failed request is not turned into an unintended close.

Route refusals carry `error`, `code` and `requestId` (proxy-level `401` omits `requestId`, and proxy-level `503` has an empty body):

| Answer                              | Meaning                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------- |
| `400 INVALID_INPUT`                 | The ID, status, reason or JSON is refused                                       |
| `401 UNAUTHENTICATED`               | No operator area session                                                        |
| `403 FORBIDDEN`                     | The session has no second factor, or the login left the list                    |
| `403`, no `code`                    | `Mutation origin not accepted.`: call it from the operations address's own page |
| `404`, empty                        | Not an operations address, or a signed-in person who is not on the list         |
| `404 NOT_FOUND`                     | No organization has that ID                                                     |
| `409 TENANT_HAS_ACTIVE_OBLIGATIONS` | Closing is blocked ([Close](#close))                                            |
| `409 TENANT_CLOSED_IS_TERMINAL`     | The organization is closed; no status can follow                                |
| `409 CONFLICT`                      | The change met another one. Read the status, then try again                     |
| `415`, no `code`                    | The `content-type` is not `application/json`                                    |
| `500`, `503`                        | The change may or may not have happened. Read the status before trying again    |

When the operator area cannot be reached, `POST /rest/v1/rpc/set_tenant_status` with an API session runs the same command:

```json
{
  "p_tenant_id": "<organization ID>",
  "p_status": "suspended",
  "p_reason": "<1 to 500 characters>"
}
```

`p_tenant_id` is a `uuid`; the others are `text`. The answer is the same object. Its refusals carry `22023` (input), `P0002` (no such organization), `42501` (operator refusal) and `40001` with the message `tenant_has_active_obligations` or `tenant_closed_is_terminal`.

### Suspend

Suspension is reversible and takes effect at the next request. It removes no membership, session, page or record.

| Who or what              | While suspended                                                                                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Staff and missionaries   | No access to the organization. Screens lead to `/no-access`. Their other organizations keep working                                                      |
| Donors                   | No portal, with one exception: at `/auth/monthly-gifts` on the donor application a signed-in donor still sees their live monthly gifts and can stop them |
| Public website, checkout | Pages, images and giving answer `404`. No new gift can start                                                                                             |
| Existing monthly gifts   | **Suspension does not stop them.** The payment provider keeps charging donors until each gift is stopped                                                 |
| Payments already started | Payments, refunds and disputes the provider reports are still recorded. Gifts do not post, and staff cannot approve, correct, refund or stop anything    |
| Invitations              | None can be issued, handed over or accepted, and their expiry keeps running (24 hours for the first administrator's, 7 days for staff and workers)       |

A donor who also gives to an active organization has to open `/auth/monthly-gifts` directly. A donor with accounts in two suspended organizations cannot use that page until one of the two is active again.

After suspending, check that the public website answers `404`. If the suspension will last, decide with the organization what happens to its monthly gifts: while it is suspended, only donors can stop active, past-due or retryable monthly gifts (a gift still in setup has no stop action until setup finishes).

### Reactivate

Send `"status": "active"`. Access, pages and images return without publishing again, and held gifts and provider work continue. Then:

1. Check the public website and one staff sign-in.
2. Reissue any first-administrator invitation that expired, and have staff resend theirs.

A closed organization cannot be reactivated.

### Close

Closing is final. No command reopens the organization, and donors lose `/auth/monthly-gifts` too. It deletes nothing and exports nothing.

**Suspend before you close an organization that has traffic.** The command also accepts a close from `active`, but new gifts can keep arriving while you settle the old ones. Work in this order, because staff can settle nothing once the organization is suspended:

1. While it is still **active**, staff stop every live monthly gift (Mission Control, Contributions) and wait until none says **Stop pending**. A gift still in setup (**Starting**) has no stop action for staff or donors; wait until the provider finishes setup, then stop it. They post or resolve waiting gifts, finish corrections, refunds and disputes, and clear **Review parked payments**.
2. **Suspend** it. The website and checkout stop, and payments already started finish.
3. **Close** it.
4. On `409 TENANT_HAS_ACTIVE_OBLIGATIONS`, something below is unsettled. If the provider still has to report it, wait and close again. If a gift has to post or staff must act, that needs an active organization: reactivate, settle it, suspend and close again.

These block closing:

- a monthly gift that is pending, active, past due or waiting to stop, or whose provider subscription is not confirmed ended;
- a pledge that is active, past due or paused;
- a payment that is pending or processing, or a gift that is received, in review or ready to post;
- an unpaid or unreconciled monthly invoice;
- a provider request that is queued, running, parked, failed or of unknown outcome;
- a provider event that is not fully processed;
- a refund or correction in progress, or a confirmed refund that is not posted;
- a dispute that is open, or lost and not posted;
- an open payment, event or invoice case.

The refusal does not say which one. This read-only query counts them; run it as [the release job connects](release-job.md#connecting-as-the-job-does). It is a guide, and the command decides: the lines marked `*` can count a row that the command accepts as settled.

```sql
BEGIN READ ONLY;
WITH org AS (SELECT '<organization ID>'::uuid AS id)
SELECT 'monthly gifts' AS blocker, count(*)
  FROM public.recurring_groups AS r, org
 WHERE r.tenant_id = org.id
   AND r.commitment_status IN ('pending', 'active', 'past_due', 'stop_pending')
UNION ALL
SELECT 'provider subscriptions', count(*)
  FROM public.recurring_execution_legs AS r, org
 WHERE r.tenant_id = org.id AND r.sub_id IS NOT NULL
   AND (r.p_status IN ('canceled', 'incomplete_expired')) IS NOT TRUE
UNION ALL
SELECT 'monthly provider requests *', count(*)
  FROM public.recurring_provider_ops AS r, org
 WHERE r.tenant_id = org.id
   AND (r.unknown_out OR r.status IN ('queued', 'sending', 'retry_wait', 'parked', 'dead_letter'))
UNION ALL
SELECT 'monthly invoice cases', count(*)
  FROM public.recurring_invoice_cases AS r, org
 WHERE r.tenant_id = org.id AND r.resolved_at IS NULL
UNION ALL
SELECT 'monthly invoices', count(*)
  FROM public.recurring_invoices AS r, org
 WHERE r.tenant_id = org.id
   AND (r.invoice_status = 'reconciliation_needed'
        OR (r.invoice_status IN ('draft', 'open', 'payment_failed') AND r.due_cents > r.paid_cents))
UNION ALL
SELECT 'pledges', count(*)
  FROM public.donor_pledges AS r, org
 WHERE r.tenant_id = org.id AND r.status IN ('active', 'past_due', 'paused')
UNION ALL
SELECT 'payments', count(*)
  FROM public.donations AS r, org
 WHERE r.tenant_id = org.id AND r.status IN ('pending', 'processing')
UNION ALL
SELECT 'payment requests', count(*)
  FROM public.donation_saga_outbox AS r, org
 WHERE r.tenant_id = org.id
   AND ((r.kind = 'legacy_saga' AND r.status <> 'completed')
        OR (r.kind = 'provider_request'
            AND (r.outcome_unknown
                 OR r.status IN ('queued', 'sending', 'retry_wait', 'parked', 'dead_letter'))))
UNION ALL
SELECT 'provider events', count(*)
  FROM public.stripe_connect_events AS r, org
 WHERE r.tenant_id = org.id
   AND r.processing_status IN ('received', 'processing', 'failed', 'dead_letter', 'deferred')
UNION ALL
SELECT 'raw provider events', count(*)
  FROM public.stripe_raw_events AS r, org
 WHERE r.tenant_id = org.id
   AND r.processing_status IN ('received', 'processing', 'failed', 'dead_letter')
UNION ALL
SELECT 'gifts not posted', count(*)
  FROM public.staged_gifts AS r, org
 WHERE r.tenant_id = org.id AND r.status IN ('received', 'needs_review', 'ready_to_post')
UNION ALL
SELECT 'corrections', count(*)
  FROM public.contribution_correction_requests AS r, org
 WHERE r.tenant_id = org.id AND r.status IN ('pending', 'decision_pending')
UNION ALL
SELECT 'refund attempts *', count(*)
  FROM public.contribution_refund_attempts AS r, org
 WHERE r.tenant_id = org.id
   AND (r.state = 'claimed'
        OR r.provider_outcome ->> 'status' IN ('pending', 'requires_action', 'local_update_failed'))
UNION ALL
SELECT 'refunds *', count(*)
  FROM private.gift_refunds AS r, org
 WHERE r.tenant_id = org.id
   AND (r.state = 'pending' OR (r.state = 'confirmed' AND NOT r.posted))
UNION ALL
SELECT 'refund reservations', count(*)
  FROM private.posted_refund_reservations AS r, org
 WHERE r.tenant_id = org.id AND r.state = 'held'
UNION ALL
SELECT 'disputes *', count(*)
  FROM public.gift_disputes AS r, org
 WHERE r.tenant_id = org.id
   AND (r.status IN ('warning', 'open') OR (r.status = 'lost' AND NOT r.loss_posted))
UNION ALL
SELECT 'payment cases', count(*)
  FROM public.payment_repair_cases AS r, org
 WHERE r.tenant_id = org.id AND r.resolved_at IS NULL
UNION ALL
SELECT 'event cases', count(*)
  FROM public.payment_event_cases AS r, org
 WHERE r.tenant_id = org.id AND r.resolved_at IS NULL;
ROLLBACK;
```

### Export a closed organization

An export copies a closed organization's records and files into one archive, for one person who was its administrator when it closed. It deletes nothing, and no command purges an organization.

There is no screen or background worker yet: call the routes from the operations address's own page, with `content-type: application/json`.

1. Start it. `POST /api/operator/offboarding-exports` with `tenantId`, `recipientUserId`, `reason` (1 to 500 characters) and `idempotencyKey`. The same key with the same recipient and reason answers the same export.
2. Run it. `POST /api/operator/offboarding-exports/{exportId}/step` with `{}` does one step. Repeat while `status` is `running`, including when `step` is `null`. A repeated or interrupted call is safe. The last step builds the archive over many calls: each writes at most one part of 32 MiB, saves its progress and answers `running` with the same step name, `archive:tar:000001`, until the last part makes the export `ready`.
3. Read the progress. `GET /api/operator/offboarding-exports?tenantId={tenantId}` gives the steps done, the counts, `missingFileCount` and `refusedFileCount`. A missing file is one that a record or Storage names but that could not be read. A refused file was not asked for, because its name is not plain (`unsafe_key`) or lies outside the organization's own folder (`outside_organization`). The archive's `manifest.json` lists both: a missing file by its name, and a refused one under `refusedFiles` by its bucket, the reason and the SHA-256 digest of its name, since the name may point at another organization.
4. When `status` is `ready`, tell the recipient to sign in with their password on Core's own admin address and to open the download there within ten minutes. Nobody else can download it, operators included. Each download is recorded. The paths depend on `CORE_SERVE_UNDER_PATHS`:

   | `CORE_SERVE_UNDER_PATHS` | Sign in        | Download                                             |
   | ------------------------ | -------------- | ---------------------------------------------------- |
   | Off (the default)        | `/login`       | `/api/offboarding-exports/{exportId}/download`       |
   | `1`                      | `/admin/login` | `/admin/api/offboarding-exports/{exportId}/download` |

| Status   | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `paused` | The operator it ran for left the list. Another operator sends `POST /api/operator/offboarding-exports/{exportId}/resume` with a `reason` and carries on. Finished steps are not repeated                                                                                                                                                                                                                                            |
| `failed` | A file changed or vanished after it was read, so the archive would not match its manifest, and `failureReason` names the file. Or `failureReason` is `another archive is stored under this export`: an object that this export did not write lies where its next part belongs. Or it is `the saved position does not fit the files of this archive`: someone saved a position without the server. Start a new export with a new key |

The archive is a `.tar` file: `manifest.json` with every digest, `rows/<table>/<page>.ndjson` and `files/<bucket>/<key>`. It holds the tables of `public` and `cms`. It leaves out the tables of `private`, `authz` and `platform` (accounting, field accounts, expenses and sealed Member Care among them), and the columns the manifest names: secrets, raw provider requests and answers, and what Member Care notes on a missionary. Raw webhook events of the payment provider are left out whole.

**Member Care is never in this export.** An organization's administrators cannot read Member Care by being administrators, so the archive leaves out, for every organization:

- every Member Care record, ordinary and sealed: notes, activities, goals and requirements;
- the pictures in those notes, the care editor's pictures and the files of sealed cases, with the rows that describe them;
- tasks, reminders and attention items made from Member Care, or made when Core failed to process mail that is left out;
- mail that moved into sealed care with its replies, and mail Support Hub had not finished sorting, with the workflow runs, Support audit lines and claims that name it;
- any picture in Storage that no ordinary picture record names, because nobody can tell whether it came from care.

**One trace stays: a bounced sealed reply.** When a reply from sealed care bounces or draws a complaint, Core adds the address to `email_suppressions`. That row belongs to the address and says nothing about care, so nothing can tell it from an ordinary delivery bounce. These rows therefore remain in the export.

The manifest's `notIncluded` says so in the same words for every organization. It never says whether an organization has such records or how many. Don't add that yourself when you tell the recipient. To hand over Member Care records, the owner must first decide who may receive them and with what clearance. No command does it today, so don't copy them by another way.

**Large archives are stored in parts.** Supabase Storage takes no object above the project's upload limit, 50 MiB by default (`file_size_limit` in `supabase/config.toml`). Core therefore stores the archive in the private bucket `tenant-exports` as `{tenantId}/{exportId}/archive.part-00001.bin`, `archive.part-00002.bin` and so on, each at most 32 MiB. The export's record lists the parts in order, each with its size and SHA-256 digest, next to the size and digest of the whole archive.

- The recipient still downloads one `.tar` file. The server sends the parts one after another, without a Storage address, and checks each part and then the whole archive against the record. If a part is missing or differs, the download breaks off before its last bytes: the file is incomplete, so tell the recipient not to use it.
- **An interrupted download can be resumed.** The server answers a request for one byte range (`Range: bytes=<offset>-`) with `206 Partial Content` and reads only the parts that hold those bytes. Every download carries `Accept-Ranges: bytes` and a strong `ETag`, which is the archive's SHA-256 digest in quotes. The recipient presses **Resume** in the browser's download list, or uses a download tool that sends the `ETag` back in `If-Range`. If the `ETag` does not match, or the request asks for several ranges, the server sends the whole archive with `200`. A range that lies outside the archive gets `416`.
- Every resumed request passes the same checks as the first one. If more than ten minutes have passed since the recipient's password sign-in, resuming answers `403` with `FRESH_PROOF_REQUIRED`: the recipient signs out first using **Switch account** on `/no-access` (or `/admin/no-access` when `CORE_SERVE_UNDER_PATHS=1`, because the admin proxy redirects signed-in visitors away from `/login` and `/admin/login`), signs in with their password again, and then resumes. A download that is already running is not cut off after ten minutes. Each resumed request is recorded as one more download, so `downloadCount` can be higher than the number of complete files.
- **Check a resumed file before using it.** For a range, the server checks each part it reads, but only the recipient holds the whole file. Give the recipient the `archiveSha256` that `GET /api/operator/offboarding-exports?tenantId={tenantId}` shows. They run `sha256sum organization-export-{exportId}.tar` (on a Mac, `shasum -a 256 organization-export-{exportId}.tar`; on Windows, `certutil -hashfile organization-export-{exportId}.tar SHA256`). The result must equal `archiveSha256`, which is also the `ETag` without its quotes. If it differs, they delete the file and download it again from the start.
- The first call of the last step fixes what the archive holds: the tables, the facts of `manifest.json` and the size of a part. The row pages and files are those of the finished steps, which never change. Each call works the list out from them again, and no caller can send one. A table that a migration adds after that is not in this export. Start a new export if the recipient needs it.
- Each call stores one part and saves where the next one starts. An interrupted call, a pause or a change of operator repeats no saved part and reads none of its sources again. Only the part that was being written is built again, and if it was already stored, its bytes are checked and kept.
- `409 STEPS_UNFINISHED` means another step was not finished when the archive was about to be completed. Run the next step.
- Keep the project's upload limit at 32 MiB or more. Below that, a full part can't be stored and the step answers `500`. Raise the limit, then run the step again. An export keeps the part size it began with.
- A step that answers `500` because Storage sent other bytes than it was asked for changes nothing. Run the step again. Only a file whose size or digest really differs, or that is gone, makes the export `failed`.

### Check the result

Use a read-only database query to verify status or resolve an ambiguous response — never resend `closed` (or another status mutation) as a status check, because if the earlier request never reached the database a repeated `closed` call irreversibly closes the organization. Connect as [the release job does](release-job.md#connecting-as-the-job-does) and read only. The first query finds an organization, the second its first-administrator invitations, the third the audit rows these steps write:

```sql
BEGIN READ ONLY;

SELECT id, name, slug, status, updated_at
  FROM public.tenants
 WHERE slug = '<slug>';

SELECT id, status, expires_at, accepted_at, revoked_at
  FROM public.membership_invitations
 WHERE tenant_id = '<organization ID>'::uuid
   AND purpose = 'operator_admin_invite'
 ORDER BY created_at, id;

SELECT created_at, action, user_id, resource_type, resource_id,
       details ->> 'previous_status' AS previous_status,
       details ->> 'new_status' AS new_status,
       details ->> 'reason' AS reason
  FROM public.audit_logs
 WHERE tenant_id = '<organization ID>'::uuid
   AND action IN ('tenant_provisioned', 'operator_admin_invitation_issued',
                  'membership_invitation_revoked', 'operator_handoff_issued',
                  'membership_invitation_accepted', 'tenant_status_changed')
 ORDER BY created_at, id;

ROLLBACK;
```

| `action`                           | Written when                                                                                                                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tenant_provisioned`               | The organization was created. A replay writes none                                                                                                                           |
| `operator_admin_invitation_issued` | The first administrator's invitation was issued, by provisioning or by a reissue                                                                                             |
| `membership_invitation_revoked`    | A reissue replaced an earlier invitation, staff revoked one of their own, or an automatic revoke fired when an issuer lost administrator access (`details.automatic = true`) |
| `operator_handoff_issued`          | A handoff link was issued                                                                                                                                                    |
| `membership_invitation_accepted`   | A person accepted an invitation, this one or a later one                                                                                                                     |
| `tenant_status_changed`            | The status changed. `details` holds the operator, both statuses and the reason                                                                                               |

### Where this is proven

- `tests/unit/acceptance/issue-2676/`: `tenant-provisioning.realstack.acceptance.test.ts` and `tenant-provisioning.localstack.test.ts` (provisioning), `operator-admin-invite.localstack.test.ts` (the invitation), `wp3a2b-set-tenant-status.realstack.acceptance.test.ts`, `set-tenant-status.localstack.test.ts` and `a4-tenant-close-guards.realstack.acceptance.test.ts` (status and closing).
- `tests/unit/packages/api/operator-tenant-status-route.test.ts` and `operator-core-handoff.test.ts` (the two operator area paths).
- `tests/unit/acceptance/issue-2683/offboarding-export.realstack.acceptance.test.ts` (the export and its download).
- `tests/unit/acceptance/issue-2685/wp12-suspended-stop.realstack.acceptance.test.ts` (a donor of a suspended organization stops a monthly gift).

## Import switches

Asym operations switches the Phase 30 import kinds and their unlocks for one organization at a time with `scripts/platform/imports-switches.ts`. Everything starts off, and import reversal starts on. The older People import under CRM does not read these switches.

Set three variables in the shell, then run a command. The token is the `aal2` access token of an [API session](#the-two-sessions); discard it when you finish.

```text
IMPORTS_SWITCHES_SUPABASE_URL      the project's Supabase origin
IMPORTS_SWITCHES_PUBLISHABLE_KEY   the project's publishable key
IMPORTS_SWITCHES_OPERATOR_TOKEN    your own aal2 access token
```

```bash
bun scripts/platform/imports-switches.ts gates --target people_import
bun scripts/platform/imports-switches.ts status --project-ref <ref> --tenant <organization id>
bun scripts/platform/imports-switches.ts evidence --project-ref <ref> --target data_tools_release --gate o102 --reference <document or suite>
bun scripts/platform/imports-switches.ts evidence --project-ref <ref> --tenant <organization id> --target people_import --gate o41 --reference <document or suite>
bun scripts/platform/imports-switches.ts on --project-ref <ref> --tenant <organization id> --target people_import --revision <n>
bun scripts/platform/imports-switches.ts off --project-ref <ref> --target import_reversal --everywhere --revision <n>
```

`--revision` is the revision `status` shows for that target, or 0 when it shows none, so a change made on an older view is refused. Leave `--tenant` out for a gate whose scope is `global`. An organization ID that no organization has is refused, and nothing changes. A refused switch-on names each gate that has no evidence. A reference is an identifier such as a path or a link, never a person's name. Evidence and changes cannot be edited or removed.

Run the script from the release you are operating. The gate list is in its code, so an older checkout checks an older list; the recorded change keeps the gates that were checked.

## Recovery

A tenant administrator can engage Emergency off on a hosted project. The operator area raises an operator's session to `aal2` (set up an authenticator, or pass the challenge); the break-glass steps below stay for an operator who cannot reach the area.

Use the approved Core operations address for operator sign-in. For an incident, verify the affected project and tenant against the release inventory. Preserve the incident reference and record the resulting control state. Staff fresh proof and provider-verified operator AAL2 serve different checks. #2956 supplies staff session enforcement; provider-side MFA rate limiting still requires separate hosted evidence. Stop and escalate an unsuccessful or rate-limited recovery to the release owner.

**Break-glass prerequisites.** Use a listed operator with a live flagged staff assignment in the affected tenant. In a trusted local HTTPS client with history, logging, redirects and cloud sync disabled, use the project's own Supabase origin and its publishable key (`apikey` header). Send JSON with `Content-Type: application/json`; keep passwords, tokens, authenticator secrets and codes out of URLs, shell arguments, tickets and logs. Stop on any non-2xx response.

1. `POST /auth/v1/token?grant_type=password` with `{"email":"…","password":"…"}`. Use the response's `access_token` as `Authorization: Bearer …` for the following Auth calls. If `user.factors` contains your verified TOTP factor, use its `id`; otherwise `POST /auth/v1/factors` with `{"factor_type":"totp","friendly_name":"Incident recovery"}`, enter the returned `totp.secret` in your authenticator, and use the returned `id`.
2. `POST /auth/v1/factors/{id}/challenge` with `{}`, then `POST /auth/v1/factors/{id}/verify` with `{"challenge_id":"…","code":"…"}` (the challenge response's `id` and your authenticator's current code). **Replace** the bearer token with the verify response's `access_token`. Enrolling a factor does not upgrade a separate browser session.
3. On the same Supabase origin, `POST /rest/v1/rpc/platform_operator_session` and `/rest/v1/rpc/current_user_assignments`, each with `{}` and the new bearer token. Check the returned operator ID against your Auth user ID and select your live staff assignment `id` for the intended `tenant_id`.
4. On the trusted **Mission Control origin** for this project, `GET /api/admin/eve/launch-readiness` with that same bearer token and `x-asym-assignment: …` (the selected assignment ID). If `governance.emergencyOff` is true and incident clearance is approved, `POST` to that same endpoint with both headers and `{"kind":"safety_control","mode":"clear_emergency","expectedStateVersion":123,"reason":"…"}`. Replace `123` with the exact `governance.stateVersion` just read and give the actual incident reason. Confirm `governance.emergencyOff` and `governance.releaseEnabled` are both false; this clears the emergency, not the kill switches or a release approval. After any failed safety-control response, read the governance state again: the control may have taken effect before the response failed. If that read fails, escalate to the release owner rather than retrying the control. On a stale version, re-read and reassess rather than retrying blindly. Discard the local session material when finished; retain the enrolled factor securely.

For a lost device, remove the lost factor from the user's Auth dashboard page or through the Auth admin API. The operator must enrol and verify a replacement; removing a factor does not satisfy the gate.

For a compromised device or account, work in this order. `platform.require_operator()` reads the list at every call and the `aal` claim of the access token the caller presents; neither removing a factor nor revoking the user's sessions ends an access token already issued, which keeps its `aal2` claim until `jwt_expiry` (up to one hour). Removing the person from the list is the one step that refuses them at once.

1. Remove the person from `authz.platform_operators` with the script (effective at the next call).
2. Revoke the user's sessions and remove the compromised factor in Auth (dashboard or admin API); for an account compromise, also reset the password.
3. Stay off the list until every access token issued before step 2 was complete has expired: a token can still be issued while step 2 is under way, before the sessions are revoked and the password is reset, and once the person is back on the list such a token passes the list check again with its old `aal2` claim. So the wait starts when the last action of step 2 has finished, and it lasts the affected hosted project's own access-token lifetime: read it from that project (Authentication settings, access token expiry), not from `supabase/config.toml`, whose `jwt_expiry` (`3600` seconds) sets local stacks only.
4. Add the person back to the list with the script, and have them set up a new authenticator in the operator area at once: until they do, their password alone is enough to enrol.

If the last operator is locked out or compromised, the release owner first adds a trusted replacement with the database script, which does not need an MFA session. Then remove the old operator before deleting the login from Auth.
