## AL-561 the messages staff see on a person's record

| Function                                                       | Security | EXECUTE grantees (exact)            |
| -------------------------------------------------------------- | -------- | ----------------------------------- |
| `private.staff_communication_outcome(text, text, text, jsonb)` | INVOKER  | `postgres` (owner)                  |
| `public.staff_person_communications(uuid, integer)`            | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357364755_al561_staff_person_communications.sql` adds both functions. The second is the one reader of `public.communication_events`, on which no request role holds a right. It resolves the caller's organization from the request's assignment and refuses with `42501` unless the caller is active staff who hold `admin.crm.manage`. Another organization's person gives no rows, like one who does not exist. It returns the kind, channel, time and outcome of each message addressed to the person's own Party, why Core stopped it and whether it was marked as spam. It returns no id, address, subject or consent snapshot. A caller who may not see an anonymous giver gets no receipt line of an anonymous gift, or of a gift that can't be found, and no correction notice of a person who has an anonymous gift. It has an empty search path, only `authenticated` may execute it, and it is listed on `AUTHENTICATED_DEFINERS`. The first function words the outcome from the stored facts and reads no table. The Down drops both.
