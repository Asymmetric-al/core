## AL-2671 N4 sign-in attempts in flight (review of pull request 2875)

| Function                                                    | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------------------- | -------- | ---------------------------------- |
| `private.sign_in_reserve(text,text,boolean)`                | INVOKER  | `postgres` (owner)                 |
| `public.reserve_sign_in_attempt(text,text)`                 | DEFINER  | `postgres` (owner), `service_role` |
| `public.settle_sign_in_attempt(text,text,timestamptz,text)` | DEFINER  | `postgres` (owner), `service_role` |
| `public.take_sign_in_attempt(text,text)`                    | DEFINER  | `postgres` (owner), `service_role` |

Migration `20261218020000_n4_sign_in_attempts_in_flight.sql` counts a sign-in attempt still with the provider apart from a refused one in `private.sign_in_windows`, so no clear forgets an attempt in flight. `public.reserve_sign_in_attempt` and `public.settle_sign_in_attempt` are new, for `service_role` alone; `private.sign_in_reserve` is the one body of both takes and no API role may execute it. `public.take_sign_in_attempt` is replaced in place for the older build, with its owner and grants unchanged; `public.release_sign_in_attempt` and `public.clear_sign_in_account` keep their bodies and grants, and only their comments change.
