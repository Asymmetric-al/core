## AL-3339 ISM-06 Partner note submission key

| Function                                                                                                        | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.record_missionary_partner_activity(uuid, uuid, text, text, text, timestamp with time zone, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.record_missionary_partner_activity(uuid, uuid, text, text, text, timestamp with time zone, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357365515_al3339_partner_note_key.sql` adds the missionary partner-note command with a submission key, and its wrapper. The same note under a used key answers the stored row and writes nothing. The six-argument pair keeps its grants for the running release.
