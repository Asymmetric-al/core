## AL-3702 bank accounts in the close of a month, and the end of a year

| Function                                                                                     | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.accept_bank_evidence_change(uuid, uuid, uuid, bigint, text, text, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.accept_bank_evidence_change(uuid, uuid, uuid, bigint, text, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_bank_evidence_changes(uuid, uuid, uuid)`                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.read_bank_evidence_changes(uuid, uuid, uuid)`                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.accept_bank_evidence(tenant_guard.command_context, uuid, date, text, uuid, uuid)`   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_evidence_accepted(uuid, uuid)`                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.bank_evidence_change_list(uuid, uuid, uuid)`                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_bank_account_states(uuid, uuid, bigint, date)`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.close_year_end_exception(uuid, uuid)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366895_al3702_year_end_close.sql`. Two commands are new. The first statement of each enters the organization and asks for its right. `read_bank_evidence_changes` asks for `accounting.view` and writes nothing: it returns which bank rows of one reconciliation are gone or new since it was finished, and what a person accepted before. `accept_bank_evidence_change` asks for `accounting.manage_setup`, and then for `accounting.confirm_policy` as well. Under the lock of the books it compares the change with the digest of what the person saw, and refuses when it is another one or when no month that the reconciliation covers is closed for good. Otherwise it writes one row in `private.bank_evidence_exceptions` for each reconciliation it covers and one audit row for each.

`hard_close_accounting_period` takes the reasons for bank accounts that aren't reconciled in its attestation. It asks for `accounting.confirm_policy` as soon as there is one. The reasons are kept in the record of the close.

The new table `private.bank_evidence_exceptions` has forced row security. The guard may read and add rows of the organization it entered; no other role holds a right, the service role included. For every role, a row that is there never changes and is never removed.

It replaces these functions with the same owner, mode and grantees: `private.bank_reconciliation_figures(uuid, uuid)`, `private.accounting_close_view`, `private.changed_bank_reconciliations`, `private.close_bank_accounts`, `tenant_guard.hard_close_accounting_period`, `tenant_guard.read_accounting_close` and `tenant_guard.read_bank_reconciliations`. No other table's grants change.
