# Eve routes are a verified operator's

## What this oracle owns

Every Eve route in Mission Control, `/api/admin/eve/*`, acts only for a
verified platform operator whose session passed a second factor. The oracle
drives each route file under `apps/admin/app/api/admin/eve` and each method it
exports, and owns the gate those routes share: `withOperation`,
`withPlatformOperation` and `confirmPlatformOperator`. It also owns the
shared `isNextPrerenderControlFlowError` check. A refusal must still reach
the caller after that check moved out of the wrapper.

## The contract at a glance

```text
POST /api/admin/eve/launch-readiness as a tenant administrator, aal2   → refused, nothing touched
GET  /api/admin/eve/governance       as an operator, aal1              → refused, nothing touched
GET  /api/admin/eve/model-policy     as tenant staff                   → refused, nothing touched
PATCH /api/admin/eve/notifications   as an operator whose check fails  → refused, nothing touched
GET  /api/admin/eve/governance       as an operator, aal2              → the handler acts, or a refusal
```

## Where it is easy to get wrong

Tenant administration feels like the senior hat in an organization, so the
obvious gate for a governance screen is "a tenant administrator, plus an
operator check for the dangerous parts". ADR-0241 removes that reading: the
emergency switch has "zero `tenantAdministrator` exemption", and a tenant
administrator gets "zero read or write access". A route that checks the
administrator flag first and the operator second still passes for an operator;
the defect shows only on a route whose options drop the operator check, or on
a gate that lets the administrator flag stand in for it. A second trap is the
second factor: the route cannot see the session's assurance level, so only the
database's answer to the operator check carries it. A gate that reads a
refusal from that check as "not sure" and goes on admits an operator on a
one-factor session.

## Laws

- `eve.routes.operator-only`: for every route file under
  `apps/admin/app/api/admin/eve`, every HTTP method it exports and every caller
  of the table below, the handler acts only when the caller is a verified
  platform operator on an aal2 session. Any other caller, a tenant
  administrator who is not a verified operator included, is refused: an error
  status, a request that did not pass the outer gate, and no table, function, storage bucket or
  service client touched.

## Model

`owedOperatorOnly` reads the caller and nothing else. It owes `refused` unless
the caller is signed in, on the operator list, on an aal2 session, and the
operator check answers with the caller's own login; then it owes the allowed
set `acts or refused`. It never reads the route, its options or the
administrator flag: ADR-0241 makes the answer the same for every route and
says the administrator flag grants nothing. The allowed set is there because
the law states a refusal and not an admission; a verified operator who is not a
tenant administrator, or who holds no assignment, may be refused today and
still meets the law.

## Histories

`eveRouteHistories` is enumerated: every route file under
`apps/admin/app/api/admin/eve` (read from the file tree, so a new route joins
on the next run), every HTTP method the imported module exposes at runtime, and every
caller in `CALLERS`. The callers are an anonymous caller, a donor member, a
missionary member, tenant staff, a tenant administrator on aal1 and on aal2,
an operator on aal1 and on aal2, an operator who is not a tenant
administrator, an operator with no assignment (whose assignment list comes
back empty), and three faults of the operator check for an aal2 operator: an
answer with no operator record,
an answer naming another login, and a failed check. A last caller is an aal2
operator whose request carries no Supabase session, which the operator check
refuses without asking the database. Every caller is a declared
state, and so is `a verified operator's request passes the outer gate`, so a
gate that refuses everyone is visible as a reach failure rather than a quiet
pass. `reachedEveRoute` names the caller's state for every history, and the
outer-gate state when the driver saw the request pass the outer gate. `labelEveRoute` names each
history by method, path and caller.

## Driver and check

`driveEveRoute` imports the route file itself and calls the method with a
same-origin JSON request with an empty object body, and a session cookie for
every caller but the one without a session. `authContextOf` supplies offline responses for the real authentication reader.
The driver keeps error reporting local. The database's answer
to `platform_operator_session` comes from `operatorAnswerOf`, which stands in
for the SQL function as ADR-0228 and its migration define it: the caller's own
login for a listed caller on aal2, 42501 for anyone else, or one of the three
faults. The driver records the status (none when the handler's result is not
a `Response`), whether the audit logger was made (the
outer gate of `authenticatedOperation` makes it once every admission check,
the operator check included, has passed, so it marks that the request passed
the outer gate; it does not prove the endpoint ran, since the inner wrapper
can still answer first, as `withPlatformOperation` does with 503 when it gets
no service client) and the wrapper's service client requests.
A throw is recorded as a crash.

The driver observes table, RPC and storage calls when their builders are made,
including schema-scoped and unawaited reads. Each REST request must match
one recorded call. The driver sets aside the operator check and the profile
and assignment reads used for authentication. A direct call to the admin
client factory outside the wrapper is beyond this recorder.
`scripts/verify/service-role-client-gate.mjs` checks those call sites.

Every caller must get an answer. A missing answer, including a verified operator’s
crash, fails `checkOperatorOnly`, and so does an answer with no HTTP status
(a handler that returns `{}` or another value that is not a `Response`), for
every caller. Where a refusal is owed, it also rejects a
request that passed the outer gate, any touched data and a
status below 400. Its calibrations engage emergency off as a tenant
administrator, read governance as an operator on aal1, read model policies
before refusing a tenant administrator, answer a donor member with 200,
change retention for an operator whose record is missing, read admin memory
for an operator whose request carries no session, and drop the answer of a
failed operator check or a verified operator’s directory read. Three more
record, through the driver's own step, an empty object returned to a tenant
administrator and to a verified operator, and a plain object carrying status
403 returned to tenant staff.

Five hand-made wrong versions, taken from ADR-0241 and not from the
calibrations, each fail the law: launch readiness's POST without the operator
option, a gate that reads the check's 42501 as a pass, a gate that accepts any
login in the answer, a gate that lets the administrator flag stand in for the
operator check, and a gate that admits when the check fails.

## Limits

- The operator record is trusted data. `operatorAnswerOf` simulates
  `public.platform_operator_session()`. That function is held by the operator
  MFA suite, the Eve SQL commands and reads by
  `tests/unit/acceptance/issue-2677/eve-governance-operator-only.realstack.acceptance.test.ts`,
  and row security on the Eve tables by
  `tests/unit/acceptance/issue-2677/eve-tenant-user-rows.realstack.acceptance.test.ts`,
  not here.
- Host binding is outside the law: the proxy refuses an Eve path off the
  operations host before any route runs, and
  `tests/unit/apps/admin/eve-operations-host-proxy.test.ts` holds that.
- Only refusal is asserted. The status code, the body and its wording are not,
  and the law does not say that a verified operator is admitted.
- Every request is a same-origin JSON request with an empty object body.
  Origin, media type and body admission belong to `withOperation`'s other
  contracts and their tests (`packages/api/tests/unit/with-operation-access.test.ts`);
  a change there that only those requests expose is an open gap of this
  oracle, listed in `eve-operator-only.oracle.gaps.json`.
- What the wrapper does after the operator check admits a caller (the
  assignment and session checks of `withOperation`, a fresh proof, the
  service client of `withPlatformOperation`, the request ID added to a
  handler's error, a Next.js prerender signal) runs only for a verified
  operator, for whom the law requires an answer; those changes are listed in the
  same ledger and held by `packages/api/tests/unit/with-operation.test.ts`.
- The refusal contract leaves the exact boolean returned inside the operator
  check, the choice of session client and server error reporting to their
  own tests. A change that refuses every caller also fails the outer-gate reach
  check; the route examples require an admitted operator to reach each handler.
  The gap ledger names the test for each of these differences. The mutation
  gate checks the shared operation wrappers and the operator check on each run.
- An exported HTTP method with a non-callable value still gets its caller histories. The missing answer fails the law.
- The route set is what the file tree holds when the oracle runs, and a
  method counts when its route file exports it by name, either directly or by
  re-export, including `export *`. A file with no HTTP method fails discovery.
  Discovery also fails if any method with a reviewed route lockdown example loses its histories.
