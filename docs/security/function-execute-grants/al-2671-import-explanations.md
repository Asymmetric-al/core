## AL-2671 import explanations

| Function                                                                         | Security | EXECUTE grantees (exact)           |
| -------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `tenant_guard.describe_import_rejection(uuid,uuid,bigint,text,text,jsonb,jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.import_gift_date_in_future(uuid,uuid,date)`                        | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.import_batch_status(uuid,uuid,bigint)`                             | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.stage_import_chunk(uuid,uuid,bigint,bigint,bigint,jsonb,boolean)`  | DEFINER  | `service_role`                     |

Migration `20270357335000_al2671_import_explanations.sql` adds the first two functions and replaces the other two in place, keeping their owners and grants. Only the guard executes the new functions, inside the file check it already runs. `describe_import_rejection` puts the field, the reason and, for a value in its own field's form, that value into words for a row the check has already rejected; it rejects nothing. It answers alike for a target that is closed, reserved, unknown or another organization's, and it never returns a name, an email address, an alias or a worker's identifier. `import_gift_date_in_future` answers whether a date is after today in the legal entity's tax time zone. `import_batch_status` also returns each rejected row's explanation, the source, the day the import started, the names of the organization's own legal entities in its totals and the counts of a reversal, to the administrator who could already read the batch.
