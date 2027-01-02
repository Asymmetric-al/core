## AL-3702 loans between Funds

| Function                                                                                  | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_fund_loan_complete()`                                                 | DEFINER  | `postgres` (owner)                      |
| `private.native_fund_loan_holds(private.accounting_fund_loans)`                           | INVOKER  | `postgres` (owner)                      |
| `private.native_fund_cash(private.accounting_entries, uuid, text)`                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_loan_restricted(private.accounting_entries, jsonb)`                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_unpaired_loans(uuid, uuid, bigint)`                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_fund_loans(uuid, uuid)`                                                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_opening_fund_loan(uuid, uuid, uuid, uuid, uuid, bigint, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_fund_loans(uuid, uuid)`                                                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.record_opening_fund_loan(uuid, uuid, uuid, uuid, uuid, bigint, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270358101200_al3702_fund_loans.sql` lets staff with `accounting.view` read the two Funds, amounts, dates and entry IDs. The list only names organization Funds. Staff with `accounting.manage_setup` may match amounts already approved in the opening under the books lock. Matching creates one immutable record and an audit row. It never posts a second opening.

The existing transfer command takes a repayment with `accounting.manage_setup`. A new loan also requires `accounting.confirm_policy`, a fresh staff proof and a policy that allows each authorized loan. The three helpers available to the guard read balances under the caller’s grants and return no donor or missionary identities. Only postgres runs the deferred trigger and the check it shares with the restore review. The public wrappers only forward to the two guarded commands. The rollback removes them once there are no loan records.

It replaces these functions with the same owner, mode and grantees: `private.accounting_store_entry`, `private.native_book_faults`, `private.native_book_guards`, `private.native_entry_check`, `private.native_entry_content`, `private.native_entry_request_within`, `private.native_entry_role_problem`, `private.native_package_findings`, `private.native_transfer_entry`, `private.native_transfer_entry_holds`, `private.native_transfer_problems`, `private.post_native_entry`, `tenant_guard.post_fund_transfer`, `tenant_guard.preview_fund_transfer` and `tenant_guard.read_accounting_entry`.
