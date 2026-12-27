## AL-2671 newest details of a monthly gift's card (foundation review FR-54)

| Function                                                                       | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------------------ | -------- | ---------------------------------- |
| `private.record_recurring_card(uuid, uuid, uuid, timestamptz, jsonb, boolean)` | INVOKER  | `postgres` (owner), `tenant_guard` |

`20270356010000_al2671_newest_recurring_card.sql` replaces the body, so a paid invoice read before a card event no longer stores the older details of the card. The signature, owner, marks and grants do not change.
