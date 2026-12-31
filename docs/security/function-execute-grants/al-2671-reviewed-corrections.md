## AL-2671 a reviewed correction belongs to what the person read

| Function                                                                                                 | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.hold_reviewed_gift(uuid, uuid, text, jsonb)`                                                    | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.require_reviewed_effect(uuid, uuid, integer, text, jsonb, uuid, text)`                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.apply_reviewed_gift_item(uuid, uuid, uuid, text, jsonb, integer, text, boolean, text)`     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.request_reviewed_gift_change(uuid, uuid, uuid, text, jsonb, integer, text, boolean, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.decide_reviewed_gift_change(uuid, uuid, text, text, boolean, text)`                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.apply_reviewed_gift_item(uuid, uuid, text, jsonb, integer, text, boolean, text)`                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.request_reviewed_gift_change(uuid, uuid, text, jsonb, integer, text, boolean, text)`             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.decide_reviewed_gift_change(uuid, text, text, boolean, text)`                                    | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357366757_al2671_reviewed_corrections.sql` adds eight functions and replaces none.

- The three commands ask for the same capability as the command they stand before (`admin.gifts.manage`, `contributions.request_corrections`, `contributions.approve_corrections`). They compare the version the person read with the version computed again under the gift's locks, and then call `apply_posted_gift_item`, `request_contribution_change` or `decide_contribution_change_request`, which check everything they checked before.
- `require_reviewed_effect` refuses a missing version and a version that no longer holds. Only the three commands call it.
- `hold_reviewed_gift` takes row locks and the gift's lock in the order of those commands. It answers nothing, changes no row and refuses an organization other than the one the command entered.

The rollback file drops the eight functions. The earlier commands stay as they are.
