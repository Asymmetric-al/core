## Functions replaced by AL-1359 (card addresses)

| Function                                                 | Security | EXECUTE grantees (exact)           |
| -------------------------------------------------------- | -------- | ---------------------------------- |
| `private.walk_screened_json(text, integer, text, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270357366620_al1359_card_link_screening.sql` replaces the body only. An address inside a section's list, such as the link of a card, now goes through `private.screened_address_lines` like every other link of a page. The signature, owner, search path and grants stay the same. The rollback restores the earlier body with the same grants.
