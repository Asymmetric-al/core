## AL-2681 WP8b effective view and fee readers

| Function                                                   | Security | EXECUTE grantees (exact)           |
| ---------------------------------------------------------- | -------- | ---------------------------------- |
| `private.historic_designated_balances(uuid, uuid, uuid[])` | INVOKER  | `postgres` (owner)                 |
| `private.historic_designated_balances(uuid, uuid)`         | INVOKER  | `postgres` (owner)                 |
| `private.posted_refundable_balances(uuid, uuid)`           | DEFINER  | `postgres` (owner), `tenant_guard` |
| `public.line_based_gift_lines(uuid, uuid[])`               | DEFINER  | `postgres` (owner), `service_role` |

Migration `20270178010000_al2681_effective_view_and_fee_readers.sql` adds the three-argument historical replay, which leaves the named entries out of the replayed history, and keeps the two-argument replay as a wrapper that names none. It replaces the refundable balances and the line-based gift lines reader so each fee entry lookup carries the gift key, and the reader seeks the effective view one line at a time. It replaces `private.posted_gift_current_lines` in place with the same columns, owner and grants. Every replaced function keeps its owner, marks and grants.
