## AL-2671 A7b public page admission

| Function                                    | Security | EXECUTE grantees (exact)                            |
| ------------------------------------------- | -------- | --------------------------------------------------- |
| `public.admit_public_request_v2(text,text)` | DEFINER  | `postgres`, `anon`, `authenticated`, `service_role` |

Migration `20270149010000_a7b_one_admission_read.sql` adds the Site standing to a refused page response.

Release 12 CONTRACT owns retirement of `public.admit_public_request(text,text)`.
Wait for all previous builds to drain and migrate its SQL callers, including
the status lookup inside v2, before revoking its grants or dropping it.
