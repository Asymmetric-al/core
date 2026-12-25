## AL-2671 staff session end reason

| Function                                              | Security | EXECUTE grantees (exact) |
| ----------------------------------------------------- | -------- | ------------------------ |
| `private.staff_session_state(uuid,uuid,uuid,boolean)` | DEFINER  | `postgres` (owner)       |

Migration `20270357365500_al2671_staff_session_end_reason.sql` changes the body
only. An expired answer also carries `"reason": "time_limit"` when Core's own
limit, 12 hours or 60 minutes without activity, ended the session. Its checks,
its writes, its owner and its grants are unchanged, and only its owner may
execute it. `public.check_staff_session`, a definer function granted to
`authenticated`, passes the answer on.

The rollback file restores the earlier body.
