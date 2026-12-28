## AL-620 CRM audit history and erasable values

| Function                                                            | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------- | -------- | ---------------------------------- |
| `tenant_guard.create_person(uuid, text, uuid, text, jsonb, uuid[])` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.guard_crm_audit_values()`                                  | INVOKER  | `postgres` (owner)                 |
| `private.crm_audit_history(uuid, text, uuid)`                       | INVOKER  | `postgres` (owner)                 |
| `private.erase_crm_audit_values(uuid, text, uuid)`                  | INVOKER  | `postgres` (owner)                 |

`20270357366596_al620_audit_values.sql` keeps the grants of the person writer from `20270357366594_al620_shared_mailbox.sql`. The import command from `20270357366595_al620_imported_person.sql` calls that writer without direct access to the values. The guard can insert the private values for a new event. Only the owner can read or clear them, and both functions require the entered tenant and the exact resource type and ID. Clearing leaves the event and a timestamp in place. No application command invokes either function. ADR-0239 keeps account closure separate from the tenant's erasure decision.

Erasing a person requires clearing the audit values with `private.erase_crm_audit_values`, erasing the receipt to clear `crm_person_receipts.values_digest` (a plain digest that can confirm a guess), and deleting the person's rows in `public.crm_shared_mailboxes` because they hold the address.
