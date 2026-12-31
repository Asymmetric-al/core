## The confirmed relink of AL-2671 (finding FR-223, one way to relink a waiting gift)

| Function                                                                                    | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text, text, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text, text, boolean)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text, text)`                | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text, text)`          | DEFINER  | none (dropped)                          |
| `tenant_guard.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text)`                | DEFINER  | none (dropped)                          |
| `public.relink_staged_gift_donor(uuid, uuid, uuid, timestamptz, text)`                      | INVOKER  | none (dropped)                          |

Migration `20270357366717_al2671_one_confirmed_relink.sql` makes the relink command ask for the confirmation itself, as the other high-risk commands do. The seven-argument command checks the capability, then asks `private.confirm_contribution_change` before it takes a lock or reads the gift. It also refuses an archived donor. The contribution screens reach it through `POST /api/admin/contribution-operations/actions`, which keeps its own checks.

The six-argument function in `public` stays only for the release that runs while the migration is applied. That release's route checks the confirmation and then calls it, so the function calls the seven-argument command with `true`. It keeps its grants. **It goes in the release after this one.** Its `tenant_guard` counterpart has no caller any more and is dropped now.

Both five-argument functions are dropped without `CASCADE`. Their one caller was the route `POST /api/admin/contributions/relink`, which leaves the app in the same change. No screen, job, script, automation or database function called that route or the functions.
