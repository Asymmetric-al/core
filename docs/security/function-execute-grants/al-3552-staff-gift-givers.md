## Functions changed by AL-3552 (FR-101, the giver of an anonymous gift on staff pages)

| Function                                                                                          | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `private.anonymous_gifts_of_pledges(uuid, uuid)`                                                  | INVOKER  | `postgres` (owner)                  |
| `public.staff_pledge_givers(uuid)`                                                                | DEFINER  | `postgres` (owner), `authenticated` |
| `public.staff_donor_activities(uuid, integer)`                                                    | DEFINER  | `postgres` (owner), `authenticated` |
| `public.crm_relationships_page(uuid, text, text[], text, boolean, integer, integer, timestamptz)` | INVOKER  | `postgres` (owner), `authenticated` |

Finance staff and the organization's administrator see the giver of an anonymous gift. Every other staff member sees the gift and its money without the giver. `private.contribution_is_anonymous` alone decides whether a gift is anonymous.

Migration `20270356510000_al3552_staff_gift_giver_readers.sql` adds two readers for `authenticated` and one private helper that asks that function which gifts of a pledge are anonymous. A pledge is withheld when it has an anonymous gift and no gift that names the same donor to the caller. Each reader takes the organization from the request's assignment and answers staff only. The migration replaces `crm_relationships_page` in place with the same signature, owner and grant: a pledge takes its donor from `staff_pledge_givers()`, and a withheld donor reads "Anonymous". The rollback drops the added functions and restores the page's former text.
