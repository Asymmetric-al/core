## AL-2671 sign-in window clean-up (foundation review, N4)

| Function                                     | Security | EXECUTE grantees (exact)           |
| -------------------------------------------- | -------- | ---------------------------------- |
| `private.sign_in_reserve(text,text,boolean)` | INVOKER  | `postgres` (owner)                 |
| `public.take_link_issuance(text, text)`      | DEFINER  | `postgres` (owner), `service_role` |
| `public.trim_sign_in_windows()`              | DEFINER  | `postgres` (owner), `service_role` |

Migration `20270357366455_al2671_sign_in_window_cleanup.sql` replaces the three functions in place with the same signature, result, owner, security, search path and grants. Each removes only the rows of windows that ended at least fifteen minutes ago, where it removed the rows of every ended window; the limits and the answers inside a window are unchanged. The rollback file restores the three.
