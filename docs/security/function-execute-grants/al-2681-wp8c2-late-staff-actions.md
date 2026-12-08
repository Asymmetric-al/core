## AL-2681 WP8c2 posted gift corrections

| Function                                                       | Security | EXECUTE grantees (exact)           |
| -------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)` | INVOKER  | `postgres` (owner), `tenant_guard` |

`20270126010000_wp8c2_7a_late_bot_followups.sql` introduces the shared margin. The proposed posted total lets a correction check its remaining balance against existing holds while holding the intake lock. Refund admission uses the original collection and posted balances.
