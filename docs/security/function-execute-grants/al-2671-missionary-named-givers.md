## AL-2671 missionary named givers

| Function                                                                                                    | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.worker_named_givers(uuid, uuid, uuid[])`                                                           | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `private.worker_seen_donors(uuid, uuid, uuid[])`                                                            | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `private.worker_monthly_support_lines(uuid, uuid)`                                                          | INVOKER  | `postgres` (owner)                      |
| `public.missionary_supporters(integer, integer)`                                                            | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_supporter_names(uuid[])`                                                                 | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_supporter_recent_gifts()`                                                                | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_supporter_gifts(uuid)`                                                                   | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_supporter_summary(timestamp with time zone, date)`                                       | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_supporter_monthly(uuid[])`                                                               | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_supporter_requests()`                                                                    | DEFINER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.missionary_supporter_recurring(uuid, uuid[], integer)`                                        | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `public.missionary_supporter_recurring(uuid, uuid[], integer)`                                              | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.signed_in_giver_starts_unnamed(uuid, uuid, uuid)`                                                   | INVOKER  | `postgres` (owner), `service_role`      |
| `public.missionary_monthly_support(uuid[])`                                                                 | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_own_tasks()`                                                                             | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_removed_update_readers(uuid[])`                                                          | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_task_page(text, timestamptz, timestamptz, text, text, text, uuid, text, jsonb, integer)` | DEFINER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.set_partner_update_access(uuid, uuid, boolean)`                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366694_al2671_missionary_named_givers.sql` adds the first twelve, each with `SET search_path = ''` and revoked by name before any grant. The public readers resolve the caller through `private.require_caller_missionary_worker()`, and the recurring reader through `tenant_guard.begin_human_command`, so the organization and the worker never come from an argument. The seven public definers are on `AUTHENTICATED_DEFINERS`.

- `worker_named_givers` holds the rule: a donor is a named giver of a worker when a posted gift to that worker, or to a fund of theirs, is not anonymous now, has money left, and the donor is not restricted. It answers donor ids and two dates. It is a definer so that `tenant_guard` can ask it for the recurring reader without rights on the gift readers.
- `worker_seen_donors` answers, of the donor ids it is asked about, those the worker sees by name: a partner assigned to them who shows their name, or a named giver. `missionary_supporter_names` and the two replaced functions below ask it. It is a definer for the same reason.
- `missionary_supporters` lists the partners assigned to the caller, as `public.missionary_own_partners` does, and after them every other named giver, with name, email, phones, preferred contact and picture. A partner who may not be named stays an unnamed row; a donor who is neither gives no row. A restricted partner stays such an unnamed row on the missionary's own list; a restricted donor who is not assigned gives none. `list_mark` is a digest of the ids in the list, in their order. Every page of one unchanged list carries the same mark, and an anonymous gift does not change it.
- `worker_monthly_support_lines` gives the lines of `private.worker_monthly_lines` and says which are older pledges. A monthly gift that may carry its giver's name does so beside an older pledge; the pledge then counts as a giver without a name.
- The other seven give the answers of `missionary_named_partners`, `missionary_recent_gifts`, `missionary_partner_gifts`, `missionary_giving_summary`, `missionary_monthly_support`, `missionary_recurring_support` and `missionary_own_follower_requests`, and also name named givers. Those readers stand for the running release, unchanged but for the count of `missionary_monthly_support` (below); a later contract migration drops them.

The same migration replaces `tenant_guard.set_partner_update_access(uuid, uuid, boolean)` and `public.missionary_removed_update_readers(uuid[])` of [AL-3534](al-3534-partner-updates.md). Both now ask `worker_seen_donors` where they asked for an assigned partner, so a missionary decides about partners-only updates for everyone they see by name. Their owners, grants and other conditions stay.

It also replaces `public.missionary_own_tasks()` and `public.missionary_task_page(text, timestamptz, timestamptz, text, text, text, uuid, text, jsonb, integer)`. A task names its assigned partner, by name, email and picture, where the partner shows their name or is a named giver of the caller. Everything else in their answers, their owners and their grants stay.

It also replaces `public.missionary_monthly_support(uuid[])`, which now counts the givers of `worker_monthly_support_lines` as `missionary_supporter_monthly` does. Both readers give the same number. Its amounts, whom it names, its shape, its owner and its grants stay.

An organization's own rows in `public.field_policies` are dormant: nothing writes them and no reader applies them. Whoever switches them on must also apply them in the six new readers that answer about a person: `missionary_supporters`, `missionary_supporter_names`, `missionary_supporter_recent_gifts`, `missionary_supporter_gifts`, `missionary_supporter_recurring` and `missionary_supporter_requests`.

Migration `20270357366695_al2671_signed_in_giver_name_start.sql` adds `signed_in_giver_starts_unnamed`. The checkout's config route calls it with the login Auth verified. It answers one yes or no about that login's own setting in the organization of the fund or worker, and `NULL` for an unknown fund or worker.
