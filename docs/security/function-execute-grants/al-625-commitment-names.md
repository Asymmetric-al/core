## AL-625 CRM commitment names

| Function                                                                                                | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.staff_pledge_givers(uuid)`                                                                      | DEFINER  | `postgres` (owner), `authenticated` |
| `public.staff_monthly_gifts()`                                                                          | DEFINER  | `postgres` (owner), `authenticated` |
| `public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamp with time zone)` | INVOKER  | `postgres` (owner), `authenticated` |

Migration `20270357366776_al625_commitment_names.sql` replaces these three readers so the commitments tab and the relationship graph agree on when staff may see a giver's name. Their signatures, owners and execution grants stay the same.

- Without a donor ID, `public.staff_pledge_givers(uuid)` returns the organization's pledges to staff with `contributions.view_detail` and no rows to other callers. It returns a null `donor_id` and sets `giver_withheld` to true when `private.crm_giving_hidden` hides the giving. A pledge whose giver is not one of the organization's own donors reads like a pledge without a giver. For staff who cannot see anonymous givers, it also withholds the giver when the donor chooses anonymity or all gifts on the pledge are anonymous. A named gift does not override the donor's choice. With a donor ID, the function returns that donor's pledges subject to the [per-gift anonymity rule](al-3552-staff-gift-givers.md).
- `public.staff_monthly_gifts()` returns the organization's monthly gifts to staff with `contributions.view_detail`. It returns a null `donor_id` when proof is missing or `private.crm_giving_hidden` hides the giving. For staff who cannot see anonymous givers, it also withholds the ID when the gift is anonymous or the donor chooses anonymity.
- `public.crm_relationships_page(...)` shows a commitment's giver name and `donorId` only when staff may see the name. Otherwise the label is “Anonymous pledge”, “Anonymous monthly gift” or “Unverified donor monthly gift”. Person and household rows also include `donorId` only when staff may see the name.

Both commitment lists check protection through merges and shared logins. Either `defaultAnonymousToPublic` or `defaultAnonymousToRecipient` set to true counts as a donor choice under `private.donor_chose_anonymity_by_id`. A missing or false setting does not.
