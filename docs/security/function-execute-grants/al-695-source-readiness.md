## AL-695 source readiness: Giving says that its posted gifts are ready

| Function                                                                                                                                                    | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.check_posted_gifts_contract(uuid, uuid)`                                                                                                      | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.check_posted_gifts_contract(uuid)`                                                                                                                  | INVOKER  | `postgres` (owner), `service_role`     |
| `public.posted_gifts_contract_due(integer)`                                                                                                                 | DEFINER  | `postgres` (owner), `service_role`     |
| `private.record_accounting_source_readiness(uuid, uuid, text, bigint, boolean, text, integer, boolean, text[], text, timestamptz, timestamptz, text, text)` | INVOKER  | `postgres` (owner), `tenant_guard`     |

Migration `20270357364600_al695_source_readiness.sql` adds the check that Giving runs on its own posted gifts, the entry for the hourly schedule `giving-contract-check` and the list of the Legal Entities whose check is due. The schedule is listed as `system` in `packages/api/src/workflows/deferred-actions.ts`: no person starts it, and it checks a Legal Entity's own records by the clock, so there is no assignment to prove.

`tenant_guard.check_posted_gifts_contract` is a worker command: it opens with `tenant_guard.enter`, reads the Legal Entity again under row level security and refuses one of another organization (`42501`). `public.check_posted_gifts_contract` takes only the Legal Entity and reads the organization from its row. The answer has counts and the names of broken rules, never a gift, a name or an amount.

`public.posted_gifts_contract_due` is a definer owned by `postgres`, because it lists Legal Entities of every organization and `tenant_guard` reads only the one it entered. It answers with at most 500 identifiers.

The migration also gives `tenant_guard` INSERT on `private.accounting_source_readiness_changes`, behind the policy `tenant_guard_giving_declares`: a row of the entered organization and of the family `posted_contributions`. The other three families stay closed until their own producers ship. No signed-in person, administrator or service role can execute the writer.
