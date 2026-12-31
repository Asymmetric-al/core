## AL-2671 donor account addresses

| Function                                                  | Security | EXECUTE grantees (exact)            |
| --------------------------------------------------------- | -------- | ----------------------------------- |
| `private.donor_account_label_for(uuid, text)`             | INVOKER  | `postgres` (owner)                  |
| `private.name_donor_account()`                            | DEFINER  | `postgres` (owner)                  |
| `private.forget_donor_account_names()`                    | DEFINER  | `postgres` (owner)                  |
| `public.resolve_donor_account_name(text)`                 | DEFINER  | `postgres` (owner), `anon`          |
| `public.donor_account_label(uuid)`                        | DEFINER  | `postgres` (owner), `service_role`  |
| `public.caller_has_donor_history_at(uuid)`                | DEFINER  | `postgres` (owner), `authenticated` |
| `public.signed_in_gift_for_fund(uuid, text, jsonb)`       | INVOKER  | `postgres` (owner), `service_role`  |
| `public.signed_in_gift_for_worker(uuid, text, jsonb)`     | INVOKER  | `postgres` (owner), `service_role`  |
| `public.signed_in_recurring_gift_for_fund(uuid, jsonb)`   | INVOKER  | `postgres` (owner), `service_role`  |
| `public.signed_in_recurring_gift_for_worker(uuid, jsonb)` | INVOKER  | `postgres` (owner), `service_role`  |
| `public.recurring_restart_terms(uuid, jsonb)`             | INVOKER  | `postgres` (owner), `service_role`  |

Migration `20270357366720_al2671_donor_account_names.sql` gives each organization's donor account its own address. `resolve_donor_account_name` is the donor proxy's read of the organization behind a label, before anybody is signed in. The proxy asks with the public key and no session, so `anon` is its only grantee. It returns the organization's id and display name. `donor_account_label` gives the server the current label of an organization, so that the hand-off from its website can lead there. `caller_has_donor_history_at` answers `caller_has_donor_history` for one organization. The private functions name an organization when it is added and remove its labels when it is deleted; the last two are trigger functions and need no grant.

The five wrappers are replaced and keep their signatures, their security and their grants. Each accepts an optional `account_organization` in its request and answers for that organization only.

No role is granted anything on `private.donor_account_names`. The down file keeps that table with its rows, `private.forget_donor_account_names()` and its trigger.
