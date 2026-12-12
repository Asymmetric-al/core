## Functions changed by AL-2671 (receipt counter steps by one)

| Function                                         | Security | EXECUTE grantees (exact) |
| ------------------------------------------------ | -------- | ------------------------ |
| `private.receipt_sequence_monotonic()` (trigger) | INVOKER  | `postgres` (owner)       |

Migration `20270154010000_al2671_receipt_counter_steps_by_one.sql` replaces the body of the trigger function `private.receipt_sequence_monotonic()`: an update of `public.legal_entity_receipt_sequences` must set `next_number` to its previous value plus one, on the same organization and legal entity, and is refused otherwise with `23514`. It preserves the function's name, `SECURITY INVOKER`, `VOLATILE`, `PARALLEL UNSAFE`, `search_path = ''`, `postgres` owner, its owner-only execute grant and both triggers that call it.
