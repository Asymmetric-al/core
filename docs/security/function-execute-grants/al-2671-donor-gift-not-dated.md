## AL-2671 donor gift not dated yet

| Function                                                         | Security | EXECUTE grantees (exact)           |
| ---------------------------------------------------------------- | -------- | ---------------------------------- |
| `public.donor_portal_gift_page(uuid, uuid, uuid, text, integer)` | DEFINER  | `postgres` (owner), `service_role` |

Migration `20270357364354_al2671_donor_gift_not_dated.sql` changes no signature,
owner or grant. The function gives the date of the donor's own staged gift
beside the status it already gave, so the portal can say when a gift was started
while the organization has not dated it. The amount given for each line no longer
counts a void, so a voided gift keeps the amount the donor gave.

The rollback file restores the earlier body.
