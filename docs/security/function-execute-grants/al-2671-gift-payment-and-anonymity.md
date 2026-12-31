## AL-2671 online payment and CRM gift anonymity

| Function                                                                                                | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.staff_crm_person_record(uuid, integer)`                                                         | DEFINER  | `postgres` (owner), `authenticated`     |
| `private.online_gift_payment(uuid, uuid, bigint)`                                                       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.amount_correction_split(uuid, uuid, bigint)`                                                   | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.write_posted_correction(tenant_guard.command_context, uuid, integer, uuid, text, jsonb, text)` | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.request_contribution_change(uuid, uuid, text, jsonb, text, boolean, uuid, boolean)`       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_contribution_change_approvals(uuid, uuid, boolean)`                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.preview_posted_gift_change(uuid, uuid, integer, text, jsonb, uuid)`                       | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366758_al2671_gift_payment_and_anonymity.sql` uses the same online payment limit for the correction form, previews, requests and posted changes. Only confirmed refunds and lost disputes reduce the original payment. The form and refusal show the payment and limit to staff who can request corrections. Only assignments with `contributions.apply_corrections` receive the two deductions. Returning either deduction separately would reveal the other by subtraction.

The person record includes the current anonymity choice for each gift the caller can see. Existing functions retain their grants and search paths. The rollback restores their earlier definitions and removes the private payment helper.
