## AL-2899 Sealed Member Care cases

| Function                                                             | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.care_worker_is_user(uuid,uuid,uuid)`                        | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `public.add_sealed_care_entry(uuid,uuid,text,integer)`               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.end_sealed_care_emergency(uuid)`                             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.review_sealed_care_emergency(uuid,text,boolean)`             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.sealed_care_case(uuid,integer)`                              | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.sealed_care_case_log(uuid,timestamptz,uuid)`                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.sealed_care_cases(uuid)`                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.sealed_care_people(uuid)`                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.sealed_care_reviews()`                                       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_sealed_care_case_closed(uuid,boolean)`                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_sealed_care_participant(uuid,uuid,text)`                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.start_sealed_care_case(uuid,uuid,text)`                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.start_sealed_care_emergency(uuid,uuid,text)`                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.take_over_sealed_care_case(uuid)`                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.add_sealed_care_entry(uuid,uuid,uuid,text,integer)`    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.end_sealed_care_emergency(uuid,uuid)`                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.lock_sealed_care_case(uuid,uuid,uuid)`                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.sealed_care_awaits_review(uuid,uuid,uuid)`             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.review_sealed_care_emergency(uuid,uuid,text,boolean)`  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.sealed_care_case(uuid,uuid,integer)`                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.sealed_care_case_log(uuid,uuid,timestamptz,uuid)`      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.sealed_care_cases(uuid,uuid)`                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.sealed_care_has_live_participant(uuid,uuid,uuid,text)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.sealed_care_open_emergency(uuid,uuid,uuid)`            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.sealed_care_people(uuid,uuid)`                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.sealed_care_person_is_live(uuid,uuid,uuid)`            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.sealed_care_review_audience(uuid,uuid,uuid)`           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.sealed_care_reviews(uuid)`                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.sealed_care_standing(uuid,uuid,uuid)`                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.sealed_care_use_to_take_over(uuid,uuid,uuid)`          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.set_sealed_care_case_closed(uuid,uuid,boolean)`        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_sealed_care_participant(uuid,uuid,uuid,text)`      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.start_sealed_care_case(uuid,uuid,uuid,text)`           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.start_sealed_care_emergency(uuid,uuid,uuid,text)`      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.take_over_sealed_care_case(uuid,uuid)`                 | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357339700_al2899_sealed_care_cases.sql` adds all of them, with six private tables. Each `tenant_guard` entry point signed-in staff may call starts with the human preamble for `care.access`. A person who is not on a case gets the answer an unknown case id gets, decided before the case is locked. Emergency access also needs a fresh staff proof and a reason, reads only, and ends after 24 hours. The `public` functions are wrappers for the Data API and run as the caller. The helpers without `authenticated` are for the entry points alone. `private.care_worker_is_user` tells whether a login is linked to the worker a case is about; it runs as its owner, so that no row policy can hide a link. A person whose own emergency access to a case waits for its review changes nobody on it and cannot close it. A case is taken over only while the review of that access is still open. The rollback file refuses while a case or an emergency access exists.
