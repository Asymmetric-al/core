## AL-1416 Website capacity profile

| Function                               | Security | EXECUTE grantees (exact) |
| -------------------------------------- | -------- | ------------------------ |
| `private.limit_open_publish_intents()` | INVOKER  | `postgres` (owner)       |

Migration `20270357366849_al1416_capacity_profile.sql` adds one trigger function on `public.publish_intents`. It holds the number of open publish confirmations of one organization and runs as the role that inserts the confirmation. No publishing function changes.
