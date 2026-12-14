## AL-2681 WP8b donor giving upkeep

| Function                                                                        | Security | EXECUTE grantees (exact) |
| ------------------------------------------------------------------------------- | -------- | ------------------------ |
| `private.donor_giving_gift_parts(uuid, uuid[], uuid[], uuid[], uuid[], uuid[])` | INVOKER  | `postgres` (owner)       |
| `private.compute_donor_giving_snapshot(uuid, uuid[])`                           | INVOKER  | `postgres` (owner)       |
| `private.rebuild_donor_giving(uuid, uuid, integer)`                             | INVOKER  | `postgres` (owner)       |
| `private.donor_giving_last_gift(uuid, uuid, text, boolean)`                     | INVOKER  | `postgres` (owner)       |
| `private.maintain_donor_giving(uuid, uuid[], uuid[], uuid[], uuid[], uuid[])`   | INVOKER  | `postgres` (owner)       |
| `private.donor_giving_after_gifts()`                                            | DEFINER  | `postgres` (owner)       |
| `private.donor_giving_after_lines()`                                            | DEFINER  | `postgres` (owner)       |
| `private.donor_giving_after_entries()`                                          | DEFINER  | `postgres` (owner)       |
| `private.donor_giving_after_successors()`                                       | DEFINER  | `postgres` (owner)       |

Migration `20270187010000_al2681_donor_giving_upkeep.sql` keeps `private.donor_giving` equal to its rebuild after every ledger change. It adds one `AFTER INSERT` statement trigger with transition rows on each of `public.posted_gifts`, `public.posted_gift_lines`, `public.posted_gift_entries` and `public.posted_gift_successors`. Each trigger runs its own new trigger function, owned by `postgres` and running as its owner so that the tenant command that wrote the ledger can maintain the closed table. Each trigger function passes its new rows to the new maintainer, `private.maintain_donor_giving`, which reduces every affected gift before and after the statement with the new shared reducer `private.donor_giving_gift_parts`, adds the summed change to each locked row and uses the new winner search `private.donor_giving_last_gift` when a last gift stops counting. The migration replaces `private.compute_donor_giving_snapshot` so that it reduces through the shared reducer, and replaces `private.rebuild_donor_giving` so that it writes only rows it has locked and starts a batch again when a currency appears after its lock. Both replacements keep their owner, marks and owner-only EXECUTE. Every function above is owned by `postgres` and revoked from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard`. Down drops the triggers, the new functions and their row type and restores both replaced functions from `20270183010000_al2681_donor_giving_summary.sql`.
