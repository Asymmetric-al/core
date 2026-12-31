## AL-1668 the Unassigned view of Support

| Function                                                                                              | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.unassigned_support_conversations(uuid, text, text, text[], text, timestamptz, text, integer)` | INVOKER  | `postgres` (owner), `authenticated` |

Migration `20270357366807_al1668_unassigned_conversations.sql` adds it. It answers one page of the unfinished Support conversations that no person has, the teams and labels they name, and how many there are in all and by status. It runs with the caller's rights, so row security on the four Support tables decides what it can see: the staff of the organization the request is for. Any other signed-in caller gets counts of zero and no rows. It is `STABLE` and writes nothing.
