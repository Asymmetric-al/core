## AL-3702 how gifts under a donor's terms are booked

| Function                                                                                                         | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_line_terms(jsonb)`                                                                           | INVOKER  | `postgres` (owner)                      |
| `private.accounting_gift_line_terms(uuid, uuid)`                                                                 | DEFINER  | `postgres` (owner)                      |
| `private.accounting_terms_line(uuid, uuid, uuid, text)`                                                          | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_terms_sets(uuid, uuid, date)`                                                                | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_accounting_donor_terms(uuid, uuid)`                                                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.decide_accounting_donor_terms(uuid, uuid, uuid, text, bigint, text, text, text, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_accounting_donor_terms(uuid, uuid)`                                                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.decide_accounting_donor_terms(uuid, uuid, uuid, text, bigint, text, text, text, text, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357352690_al3702_donor_terms.sql` adds two guarded human commands with their `public` wrappers. `read_accounting_donor_terms` needs `accounting.view` and writes nothing. `decide_accounting_donor_terms` needs `accounting.confirm_policy` and a fresh staff proof, as confirming the accounting policy does, and appends one decision and one audit row, or nothing. The audit row holds ids, the digest of the words and the three answers, never the words, the reason or an amount.

`private.accounting_terms_decisions` is never changed or removed: triggers that stay on in replica mode refuse it for every role. No request role reads it, the service role included. It keeps no copy of the donor's words, only their digest and the id of one posted line that carries them.

`private.accounting_terms_sets` and `private.accounting_terms_line` are definers because the guard does not read what a gift line was given for. Both refuse an organization other than the one entered. The first counts and sums, the second returns one line id; neither names a donor or a gift. For a Fund that is a missionary's now, the reader shows no name, words, money or reason, and the command takes no decision.

`private.accounting_gift_line_terms` keeps its signature, owner and grants. It answers from the newest decision on exactly a line's terms, with the key of the terms and the version of the decision, and with nothing while there is none.
