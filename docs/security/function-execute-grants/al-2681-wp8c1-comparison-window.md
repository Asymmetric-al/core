## Functions changed by AL-2681 (WP8c1, the review of pull request 2901: the comparison window)

| Function                                                    | Security | EXECUTE grantees (exact)               |
| ----------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.compare_provider_payments(uuid, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.reconcile_payment_account(uuid, uuid, jsonb)` | DEFINER  | `tenant_guard` (owner), `service_role` |

`20261218020200_wp8c1_comparison_window.sql` replaces both guard functions as
their owner, each with its signature, security and grantees unchanged, and
adds `public.payment_provider_accounts.payments_window_from`, the lower bound
of a comparison pass's window, stored beside the pass's cursor and `NULL`
between passes; the guard gets `UPDATE` of that column alone. The comparison
stores a page's `created_gte` when the page starts a pass, keeps the stored
bound while the pass goes on (a pass that has none takes the page's), refuses
a page of the pass listed from another bound (`22023
comparison_window_changed`) or continued from a cursor it does not hold
(`22023 comparison_cursor_changed`, for a page that names its
`starting_after`), and clears the bound with the cursor when the pass
completes. Every reconcile answer that carries the cursor also carries
`payments_window_from`. The public wrappers are not replaced. No other grant
changes.
