## AL-2350 an opt-out from one email list

| Function                                                | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------- | -------- | ----------------------------------- |
| `public.mail_delivery_apply_event(jsonb)`               | DEFINER  | `postgres` (owner), `service_role`  |
| `private.mail_addresses_scrub(integer, integer)`        | INVOKER  | `postgres` (owner)                  |
| `private.mail_suppressions_normalize()`                 | INVOKER  | `postgres` (owner)                  |
| `private.member_invitation_handoff_allowed(uuid, text)` | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `public.staff_receipt_delivery_states(uuid[], boolean)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270268054000_al2350_list_opt_out_scope.sql` replaces the five functions in place, each from its definition in the database. Their signatures, marks and grants do not change, and the migration issues no function grant or revoke. The event writer names the new unique index, which counts the list an opt-out names. The two cleanup functions merge two rows of one address only when the list is also the same. The invitation check and the staff receipt states refuse an address with more than 150 suppression rows, the number the consent gate reads, instead of 50. The rollback file restores the earlier bodies with the same grants.
