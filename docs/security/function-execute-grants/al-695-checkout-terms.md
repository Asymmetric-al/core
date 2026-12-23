## AL-695 the words a donor saw at checkout

| Function                                                         | Security | EXECUTE grantees (exact)                    |
| ---------------------------------------------------------------- | -------- | ------------------------------------------- |
| `private.checkout_fund_terms(uuid,uuid)`                         | INVOKER  | `postgres` (owner)                          |
| `private.checkout_terms_for(uuid,jsonb)`                         | DEFINER  | `postgres` (owner), `tenant_guard`          |
| `private.shown_terms_changed(uuid,jsonb,jsonb)`                  | DEFINER  | `postgres` (owner), `tenant_guard`          |
| `private.with_shown_terms(jsonb,uuid,uuid,text)`                 | INVOKER  | `postgres` (owner)                          |
| `private.donor_terms_at_posting(jsonb,jsonb)`                    | INVOKER  | `postgres` (owner)                          |
| `private.shown_terms_of_posted_line()`                           | DEFINER  | `postgres` (owner)                          |
| `public.checkout_giving_config_with_terms(text,jsonb,text,uuid)` | DEFINER  | `postgres` (owner), `anon`, `authenticated` |

Migration `20270350080000_al695_checkout_terms.sql` adds these seven functions. `private.checkout_fund_terms` is the one place that writes the words of a fund: its public name, its public note and, for an organization-level fund, one sentence about its restriction class. It answers nothing for a worker's fund, the fee-cover fund and a fund without a name. `private.checkout_terms_for` lists those words for the funds of a request, and `private.shown_terms_changed` says whether a digest that a checkout page sent back is not the digest of the fund's words now. Both run as their owner because `tenant_guard` cannot read all the facts under them, and both take the tenant their caller has already entered.

`private.with_shown_terms`, `private.donor_terms_at_posting` and the trigger `private.shown_terms_of_posted_line` put the words on a new gift line, a monthly sign-up and the posted line. They run only inside triggers that `postgres` owns.

`public.checkout_giving_config_with_terms` admits a request exactly as `public.checkout_giving_config` does and adds one output, `fund_terms`. The older function stays, because the release that is running reads it and the public site still asks it which targets take a gift. The new one is in `anon-definer-allowlist.json` and `definer-caller-check-exceptions.json`.

The migration also replaces six functions in place, with the same signature, owner, security and grants: `tenant_guard.begin_line_gift`, `tenant_guard.begin_recurring_gift` and `tenant_guard.signed_in_gift` (as `tenant_guard`), and `private.purpose_donation_intake_line`, `private.purpose_recurring_line_term` and `private.monthly_signup_terms`. It gives `tenant_guard` `INSERT` on `purpose_snapshot` of `public.donation_intake_lines` and no `SELECT`. The rollback file drops the seven new functions and the trigger, restores the six earlier bodies and takes the column grant back.
