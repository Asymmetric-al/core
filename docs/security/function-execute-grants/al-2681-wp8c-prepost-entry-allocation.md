## AL-2681 WP8c posted-gift entry allocation and pre-post finalization

| Function                                                                                 | Security | EXECUTE grantees (exact)           |
| ---------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.book_gift_effect_entries(uuid, uuid, uuid, text, bigint, jsonb, text, boolean)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.book_gift_effect(uuid, uuid, uuid, text, bigint, jsonb, text, boolean)`         | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.finalize_preposted_gift_effects(uuid, uuid)`                                    | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.current_receipt_source(uuid, uuid)`                                             | INVOKER  | `postgres` (owner)                 |

Migration `20270177010000_al2681_prepost_entry_allocation.sql` extracts the ledger-only entry allocation helper from `private.book_gift_effect`, adds the pre-post financial finalization helper returning conserved net line balances, and tightens `private.current_receipt_source` to validate earlier void transitions before returning `withdrawn` on a void head. No public wrappers are added and existing grants remain unchanged.
