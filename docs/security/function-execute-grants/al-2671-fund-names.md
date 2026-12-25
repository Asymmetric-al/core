## AL-2671 fund names (a withheld worker name in an organization fund)

| Function                                                                       | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.withheld_worker_names(uuid)`                                          | INVOKER  | `postgres` (owner)                      |
| `private.refuse_worker_name_in_fund(uuid, text, text)`                         | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `public.fund_names_to_review()`                                                | DEFINER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.create_organization_fund(uuid, uuid, text, text, text, text)`    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.update_organization_fund(uuid, uuid, text, text, text, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_organization_fund_visibility(uuid, uuid, text, text)`        | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357382100_al2671_fund_names.sql` adds one list of the names an
organization withholds, which only its owner may execute, and two functions that
read it. `private.refuse_worker_name_in_fund` refuses a tenant other than the one
the guard set and raises or returns nothing, so `tenant_guard` never reads the
names. `public.fund_names_to_review()` takes no argument: it reads the caller's
selected organization, refuses a caller without `safety.restrict_publication`
(`42501`) and returns organization funds with the IDs of the workers concerned.

The three fund commands keep their signatures, owners and grants. They refuse a
new or changed name or public note that holds a withheld name, and showing a fund
publicly while its stored texts hold one.

The rollback file restores the earlier commands and drops the three new functions.
