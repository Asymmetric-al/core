## AL-2681 WP8c receipt reissue targets expand

| Function                                       | Security | EXECUTE grantees (exact) |
| ---------------------------------------------- | -------- | ------------------------ |
| `private.due_receipt_reissues(integer)`        | INVOKER  | `postgres` (owner)       |
| `private.process_receipt_reissues(integer)`    | INVOKER  | `postgres` (owner)       |
| `private.register_reissued_receipt_delivery()` | DEFINER  | `postgres` (owner)       |
| `private.validate_receipt_reissue_refs()`      | DEFINER  | `postgres` (owner)       |

Migration `20270186010000_al2681_receipt_reissue_targets_expand.sql` expands `private.receipt_reissues` with a surrogate primary key (`id`), nullable unique `previous_facts_id`, closed `mail_reason`, widened `mail_disposition`, `next_attempt_at`, bounded `failure_count`, safe `reason_code`, unique `primary_delivery_id`, composite tenant foreign keys, partial due/current indexes, and a postgres-owned trigger function `private.validate_receipt_reissue_refs()` that verifies same-gift fact references, ascending version order, and same-gift receipt delivery links without locking `public.gift_receipt_facts` for an index build. It replaces `private.process_receipt_reissues(integer)` to take the posted-gift advisory lock before locking the target queue row with `FOR UPDATE SKIP LOCKED` and re-reading the head facts, and replaces `private.due_receipt_reissues(integer)` and `private.register_reissued_receipt_delivery()` to address rows by `id` while gating the label mail path on `previous_facts_id IS NOT NULL` so mail-only rows without a predecessor remain disabled. Every replaced function retains its existing owner, security mode, volatility, parallel safety, empty `search_path`, and owner-only EXECUTE grants; no role outside `postgres` receives EXECUTE on any of the four functions.
