## AL-1144 what feeds a support assignment

| Function                                                                            | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.field_support_target_link(uuid, text, uuid, timestamptz)`                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_field_support_sources(uuid, uuid, text, uuid, text, text, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_field_support_source(uuid, uuid, uuid, jsonb, uuid, uuid)`        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_field_support_sources(uuid, uuid, text, uuid, text, text, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_field_support_source(uuid, uuid, uuid, jsonb, uuid, uuid)`              | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357365582_al1144_support_sources.sql` adds two guarded human commands with their `public` wrappers, and one private function that says which support assignment a missionary or a fund counts for at one time. `read_field_support_sources` needs `field_accounts.view_assignments` and writes nothing. `set_field_support_source` needs `field_accounts.manage_assignments`. In one transaction it appends one row and one audit row for each of 1 to 200 missionaries and funds, or nothing at all.

Since `20270357366786_al1144_support_source_scope.sql`, `set_field_support_source` answers for a Legal Entity outside the caller's assignment before it takes that entity's lock, so nobody can keep another entity of their own organization waiting. Since the earlier migration `20270357366585`, `read_field_support_sources` compares names with `authz.search_term` and `authz.search_matches`, as the other staff searches do, so a name is found with and without its accents. Owners and grants did not change.

Both answer only for the Legal Entities the caller's assignment holds. A missionary, fund, support assignment or entity of another organization, one that does not exist, one of an entity the assignment does not hold and the reserved fee-cover fund get the same answer. A protected worker, and a fund that names one, show the public name or "Name withheld", and a search does not find them by the stored name. The audit rows carry IDs only.

No request role reads or writes `private.field_support_sources`, the service role included, and triggers that stay on in replica mode refuse every change of a row for every role. The table holds no amount, and neither command reads or changes a gift.
