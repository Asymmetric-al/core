## AL-2681 WP8b giving month upkeep

| Function                                                                      | Security | EXECUTE grantees (exact) |
| ----------------------------------------------------------------------------- | -------- | ------------------------ |
| `private.giving_month_shard(uuid)`                                            | INVOKER  | `postgres` (owner)       |
| `private.compute_giving_month_bucket(uuid, text, date, smallint)`             | INVOKER  | `postgres` (owner)       |
| `private.maintain_giving_month(uuid, private.donor_giving_change[])`          | INVOKER  | `postgres` (owner)       |
| `private.rebuild_giving_month_bucket(uuid, text, date, smallint)`             | INVOKER  | `postgres` (owner)       |
| `private.rebuild_giving_month(uuid, text, date, smallint, integer)`           | INVOKER  | `postgres` (owner)       |
| `private.check_giving_month_coverage(uuid)`                                   | INVOKER  | `postgres` (owner)       |
| `private.maintain_donor_giving(uuid, uuid[], uuid[], uuid[], uuid[], uuid[])` | INVOKER  | `postgres` (owner)       |

Migration `20270211010000_al2681_giving_month_upkeep.sql` adds `private.giving_month`, monthly giving per organization, currency, month and shard, created empty, owned by `postgres`, under forced row security with no policy and no privilege for any request role. It is rebuilt from the posted ledger and is never a source of truth; no reader may use it until the months backfill has ended with coverage complete after the release. The six new functions are owned by `postgres` and revoked from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard`: the shard of a donor, one bucket's figures from the ledger, the upkeep that applies one statement's gift changes to the buckets, the owner's rebuild of one bucket and of one organization's buckets in batches, and the bucket law that checks every bucket against an independent recompute and returns counts only. The migration replaces `private.maintain_donor_giving` whole, with every mark restated, so that it hands its changes to `private.maintain_giving_month` after its own rows are written; PostgreSQL keeps its owner `postgres` and its owner-only EXECUTE, which the migration does not grant or revoke again. The ledger triggers are unchanged. Down restores `private.maintain_donor_giving` from `20270187010000_al2681_donor_giving_upkeep.sql` and drops the six functions and the table.
