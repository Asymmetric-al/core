## AL-705 the organization's choice about the card processing fee

| Function                                                           | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.checkout_card_fee(uuid)`                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.shown_card_fee_changed(uuid,bigint,jsonb)`                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.checkout_card_fee(text)`                                   | DEFINER  | `postgres` (owner), `service_role`      |
| `tenant_guard.read_card_fee_setting(uuid)`                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_card_fee_setting(uuid)`                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.set_card_fee_setting(uuid,text,integer,bigint,text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.set_card_fee_setting(uuid,text,integer,bigint,text)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.donor_annual_activity(integer)`                            | DEFINER  | `postgres` (owner), `authenticated`     |

Migration `20270357366783_al705_fee_choice.sql` adds the first seven functions and the table `public.tenant_fee_cover_config`. `private.checkout_card_fee` is the one place that reads the setting and holds the default for an organization without a row. `private.shown_card_fee_changed` says whether a fee that a checkout page showed is not offered any more, or was worked out with another rate than the present one. Both run with the rights of their caller.

`tenant_guard.read_card_fee_setting` is a human reader and `tenant_guard.set_card_fee_setting` a human command. Both need `payments.manage_account`, and the command also needs fresh staff proof, a reason and the revision that staff saw. It records the change in `crm_command_logs` and `audit_logs`, with the reason only as a digest. Each has a `public` wrapper with the rights of its caller.

`public.checkout_card_fee` answers the choice, the rate and the organization's ID for the host of an active website, and nothing else. The server of the public website asks for it and passes only the choice and the rate to the browser. It is closed to `anon` and `authenticated`, so no new entry in `anon-definer-allowlist.json` or `definer-caller-check-exceptions.json` is needed. If it fails, checkout opens without the box and without a fee.

The table is closed to `anon`, `authenticated` and `service_role`. `tenant_guard` has `SELECT`, `INSERT` and `UPDATE` through the policy `tenant_guard_isolation`.

The donor's annual activity now separates the original processing fee from a gift to one purpose, including after a refund. `public.donor_annual_activity` keeps the same account, tenant and public name checks.

The other seven functions replaced in place are `tenant_guard.begin_line_gift`, `tenant_guard.check_signed_in_repeat_gift`, `tenant_guard.begin_recurring_gift` and `tenant_guard.signed_in_gift` (as `tenant_guard`), and `private.queue_recurring_change`, `private.recurring_donor_page` and `private.create_legal_entity_with_starter_funds`. All eight replacements keep their signatures, owners, security and grants. The rollback file drops the seven new functions and the table and restores the eight earlier bodies. It refuses while an organization has saved a choice.
