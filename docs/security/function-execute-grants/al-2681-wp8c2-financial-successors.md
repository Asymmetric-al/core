## AL-2681 WP8c2 financial successors

| Function                                                                                | Security | EXECUTE grantees (exact)                           |
| --------------------------------------------------------------------------------------- | -------- | -------------------------------------------------- |
| `private.append_posted_gift_successor(uuid, integer, uuid, text, jsonb, text, boolean)` | INVOKER  | `postgres` (owner)                                 |
| `private.serialize_receipt_fact_version()`                                              | DEFINER  | `postgres` (owner)                                 |
| `private.safe_receipt_designation(uuid, uuid, text)`                                    | INVOKER  | `postgres` (owner)                                 |
| `private.posted_receipt_claim_current(uuid, uuid)`                                      | INVOKER  | `postgres` (owner)                                 |
| `public.posted_gift_effective_lines_for_staff(uuid, uuid, uuid, date, date)`            | DEFINER  | `postgres` (owner), `authenticated`                |
| `public.posted_gift_anonymity_for_staff(uuid[])`                                        | DEFINER  | `postgres` (owner), `authenticated`                |
| `public.posted_gift_effective_lines_for_tenant(uuid, uuid, uuid, uuid, date, date)`     | DEFINER  | `postgres` (owner), `service_role`                 |
| `public.line_based_gift_lines(uuid, uuid[])`                                            | DEFINER  | `postgres` (owner), `service_role`                 |
| `public.crm_donor_posted_summaries(uuid, uuid[])`                                       | DEFINER  | `postgres` (owner), `authenticated`                |
| `public.check_correction_receipt_claim_current(uuid, uuid, uuid, uuid)`                 | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard` |

Migration `20261231020000_wp8c2_financial_successors.sql` stages the private writer for a future staff command. Inside the transaction it checks the selected live assignment for `contributions.apply_corrections`. Existing reader grants continue to serve their respective roles. The private receipt predicate checks the current facts version, void status and worker labels.
