## Functions added by AL-2674 (emergency grants apply once per identity)

| Function                                                                                                                                                      | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `public.apply_eve_budget_emergency_override(uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid, text, uuid, text, uuid, text, text)`   | DEFINER  | `postgres` (owner), `service_role` |
| `public.apply_eve_model_budget_override(uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid, text, uuid, text, uuid, text, text)` | DEFINER  | `postgres` (owner), `service_role` |

`20261223070000_eve_grants_apply_once.sql` adds the two functions beside
`public.create_eve_budget_emergency_override` and
`public.create_eve_model_budget_override`, which the build before it still
calls and which stay unchanged. Each new function takes the grant's identity,
made in the browser once per press, as its first argument. The first call with
an identity writes the grant under it, with its audit record (and, for the
budget, its policy decision). A repeat for the same organization, person and
contents writes nothing and answers the same identity; a repeat with other
contents, by another person or for another organization is refused. Both have
an empty search path and qualified names. The migration revokes `PUBLIC`,
`anon`, `authenticated` and `service_role` by name before granting EXECUTE to
`service_role` alone, as the two functions they stand beside allow. No table
grant changes.

While emergency off is on, `public.apply_eve_model_budget_override` writes
no grant and does not store the grant's identity: it records one audit row
with the outcome `blocked` and answers `NULL`. A repeat of the same identity
after emergency off is cleared is therefore a first call, not a replay.
`20270101010000_eve_launch_commands.sql` (AL-2681) keeps this and adds a lock
on the identity before the first lookup.
