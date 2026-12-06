## Functions replaced by AL-2671 (N5 part 2, pull request 1b, a website name is proved ready by its tested refusals)

| Function                                                                               | Security | EXECUTE grantees (exact)           |
| -------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.record_site_domain_check(uuid, bigint, timestamptz, text, uuid, uuid, jsonb)` | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.activate_site_domain(uuid, text, uuid, uuid)`                                 | DEFINER  | `postgres` (owner), `tenant_guard` |

Migration `20261216010000_n5_2_readiness_refusals.sql` replaces both functions with CREATE OR REPLACE, keeping their owner, signature and grants. It revokes `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard` by name before granting `tenant_guard` again. `private.record_site_domain_check` takes the new proof step `refusals` in place of `sign_in_ready`, refuses an observation time more than 5 seconds ahead or more than 2 minutes behind the database's time, stores the time the check supplied and orders a step's observations by it, and caps what it writes to the name's proof columns at the database's time. `private.activate_site_domain` reads the latest `refusals` observation and never `sign_in_ready`. The `tenant_guard` commands that call them (`record_domain_check`, `activate_domain`) are unchanged.

Since `20261216010200_n5_2_one_clock.sql` (pull request 1c, `al-2671-n5-2-pr1c-one-clock.md`) the 5 seconds are gone: an observation time later than the database's clock at the moment it checks is refused. The 2 minute floor stays.
