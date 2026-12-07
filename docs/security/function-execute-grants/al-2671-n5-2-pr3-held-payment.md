## Functions added or changed by AL-2671 (N5 part 2, pull request 3, held payment)

| Function                                                   | Security | EXECUTE grantees (exact)               |
| ---------------------------------------------------------- | -------- | -------------------------------------- |
| `private.giving_config_for(uuid, jsonb, uuid, uuid, text)` | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.giving_config_for(uuid, jsonb, uuid)`             | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `public.checkout_giving_config(text, jsonb, text, uuid)`   | DEFINER  | `postgres`, `anon`, `authenticated`    |
| `tenant_guard.signed_in_gift(uuid, jsonb, text, jsonb)`    | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.money_apply_payment_event(uuid)`             | INVOKER  | `postgres` (owner), `tenant_guard`     |

Migration `20270104010000_n5_2_pr3_held_payment.sql` lets the config step answer for a login's own held payment on a fund that has closed or been hidden, sends a giver who began on an active alias of a Site back to it, and keeps settlement from posting a signed-in gift to a donor another login owns.

- **The config read with a held fund and a return.** `private.giving_config_for(tenant, targets, source Site, held fund, return host)` is new. It is the config read's body with two changes. The held fund is admitted whatever its state, never the reserved fee-cover fund; every other target is read as before, so another closed or hidden target still answers nothing. The way back is the return host when it is an active name of the source Site serving the website, and otherwise the Site's primary name as before. It is `SECURITY DEFINER`, owner `postgres`, empty search path and executable by `tenant_guard` alone.
- **The config read without them.** `private.giving_config_for(tenant, targets, source Site)` keeps its signature, owner and grants and now calls the new form with no held fund and no return host, for callers without a validated return host. The guest wrapper, owned by `postgres`, passes its admitted website host to the five-argument reader.
- **The guard command.** `tenant_guard.signed_in_gift` lets `config` through the closed-fund pass on the terms the replay already had: only when the login's own key began a gift whose first line is that fund. It then passes that fund as the held fund, and the request's `return_host` as the return host. It keeps its signature, owner and grants and was changed as `tenant_guard`.
- **Settlement.** `tenant_guard.money_apply_payment_event` keeps its signature, owner, `SECURITY INVOKER` mode and grants. A signed-in gift matched by address to a donor that another login owns by settlement is posted to no donor and waits for staff.
