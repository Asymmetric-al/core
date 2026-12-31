## AL-2671 what the donor will see, before a correction is confirmed

| Function                                                                                                | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.receipt_version_reason(text, text, bigint)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.receipt_change(text, text)`                                                                    | INVOKER  | `postgres` (owner)                      |
| `private.posted_change_effect(uuid, uuid, text, jsonb)`                                                 | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.write_posted_correction(tenant_guard.command_context, uuid, integer, uuid, text, jsonb, text)` | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.book_gift_effect(uuid, uuid, uuid, text, bigint, jsonb, text, boolean)`                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.preview_posted_gift_change(uuid, uuid, integer, text, jsonb, uuid)`                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.preview_posted_gift_change(uuid, integer, text, jsonb, uuid)`                                   | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357366756_al2671_donor_consequence_preview.sql` adds five functions and replaces two in place, with the same signature, owner, marks, grants and empty search path.

- `receipt_version_reason` holds the one rule for the receipt of a changed gift. It touches no table. `write_posted_correction` and `book_gift_effect` now call it, and what they write does not change.
- `receipt_change` says in one word what a change does to the donor's receipt. It touches no table, and only `posted_change_effect` calls it.
- `posted_change_effect` answers what one change does to the gift in the donor's giving history and to its receipt. It reads only the organization the command entered, writes nothing, and names a worker only through `private.donor_worker_designation`.
- `preview_posted_gift_change` asks for `admin.gifts.manage` and then for the capability of the command it stands before: running refunds, applying or requesting corrections, or, for another person's pending request, approving corrections. It checks the gift revision and writes nothing. Beside the effect it answers a version: a digest of the gift, its revision, the change and the whole effect.

The rollback file restores the two earlier bodies and drops the five new functions.
