## AL-1185 Expense corrections in the claimant and staff views

| Function                                              | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.read_own_expenses(uuid, uuid, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_submitted_expenses(uuid, uuid)`    | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366852_al1185_expense_corrections.sql` replaces both readers in place. Both compare the two most recent submissions of a claim, skipping drafts. A comparison includes the immediately preceding version, amount in minor units and currency.

Claimants need current participation and workspace access for the Support Assignment on each version. The reader checks the draft, the latest submission and its immediate predecessor separately. It never substitutes an older submission. If only the predecessor is hidden, the comparison stays empty.

Callers pass `p_entry_only` explicitly to `read_own_expenses`. The three values select a response format under the same authorization rules.

- `TRUE` checks whether to offer the Expenses entry point and returns no claim data. It applies the legacy filter unless the client sends both `x-asym-expense-view: entry` and `x-asym-expense-list: history`. The API forwards the history marker on that entry check so a client can open a list containing only corrected drafts even after expenses are turned off.
- `FALSE` serves the legacy list. Older applications treat a null `sent_at` as never sent and offer **Put away**. If the latest submission is hidden, the reader omits the claim before taking 50 rows and one lookahead row. It still returns never-sent drafts and claims with visible submissions.
- `NULL` serves the history view. If the claimant can see the corrected draft but has lost access to the last submission, the reader retains only its version in `sent_version` and sets `sent_details_hidden` to true. It withholds the submission time, amount, currency, decision and comparison. The flag is false for all other claims.

The missionary API maps `x-asym-expense-view: entry` to `TRUE` and `x-asym-expense-view: history` to `NULL`. Requests without the header use `FALSE`, as do older API instances.

Staff still need `expenses.review` and access to the Legal Entity. They can see whether a newer draft exists, but its contents stay private. The function owners, EXECUTE grants and public wrappers are unchanged.

Apply the migration before deploying applications that need correction fields. Retire those application versions before running `rollback_20270357366852_al1185_expense_corrections.sql`. The rollback restores the earlier response fields while retaining per-submission access checks. Both `FALSE` and `NULL` then serve the safe legacy list. Reapplying either script preserves existing expense and decision records.
