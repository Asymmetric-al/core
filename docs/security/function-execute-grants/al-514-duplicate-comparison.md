## AL-514 duplicate comparison

| Function                                                                                       | Security | EXECUTE grantees (exact)            |
| ---------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `private.crm_person_state_for_party(uuid, uuid)`                                               | INVOKER  | `postgres` (owner)                  |
| `private.crm_person_state(uuid, uuid)`                                                         | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.crm_visible_duplicate_pair(uuid, text, uuid, uuid)`                                   | INVOKER  | `postgres` (owner)                  |
| `public.crm_duplicate_pair_visible(uuid)`                                                      | DEFINER  | `postgres` (owner), `authenticated` |
| `public.crm_duplicate_pairs(uuid, uuid, text[], text[], smallint, timestamptz, uuid, integer)` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.crm_duplicate_pair(uuid, uuid)`                                                        | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357366777_al514_duplicate_comparison.sql` adds read-only duplicate pair comparison behind one shared visibility rule in `private.crm_visible_duplicate_pair`. A pair is visible only when it is open, both original and both surviving donors exist in the caller's selected organization, none of them or their linked accounts is protected, and the survivors are distinct.

Both surviving records must still be in use. The rule applies the same conditions as duplicate search. It excludes merged parties, archived parties and donors, records withdrawn by import reversal and missing records. Inactive and deceased people remain eligible. Restoring a record brings its open pairs back into the list, detail, table and drawer without running another search. The search command's `private.crm_person_state` still requires entry into the organization. It shares the state query in `private.crm_person_state_for_party` with the comparison reader, which verifies the selected staff assignment. Both paths use the same tenant and party keys. Reading a pair leaves the transaction's tenant setting unchanged.

Both `public.crm_duplicate_pairs` and `public.crm_duplicate_pair` require an active staff assignment with `admin.crm.manage` in the selected organization (`42501` otherwise) and return no trace of any hidden pair. `public.crm_duplicate_pair` counts current relationships through `public.crm_relationship_list` with the caller's rights (capped at `100+`) and reads giving figures through `public.staff_crm_person_record` only when the caller holds `contributions.view_detail`.

An authenticated-only `RESTRICTIVE` policy (`crm_duplicate_pairs_visible_only`) on `public.donor_merge_candidates` calls `public.crm_duplicate_pair_visible` so direct signed-in table reads and record-drawer duplicate warnings enforce the same rule while leaving `tenant_guard` writes and reads unchanged.

Migration `20270357366778_al514_partner_create_index.sql` indexes `crm_command_logs` by organization and donor for `missionary.partner.create` receipts. The comparison checks the same evidence for “Made by” and no grants change.
