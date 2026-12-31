## AL-513 duplicate search

| Function                                                | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------- | -------- | --------------------------------------- |
| `private.crm_similar_names(text, text)`                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.crm_duplicate_decisions(uuid)`                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.crm_record_separation()`                       | DEFINER  | `postgres` (owner)                      |
| `private.crm_duplicate_pairs(uuid, integer)`            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.file_crm_duplicate_pairs(uuid, jsonb)`         | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.scan_crm_duplicates(uuid, integer)`            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.scan_crm_duplicates_now(uuid, integer)`   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.scan_crm_duplicates_now(uuid, integer)`         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.crm_duplicate_scans_due(integer)`               | DEFINER  | `postgres` (owner), `service_role`      |
| `tenant_guard.scan_crm_duplicates(uuid, uuid, integer)` | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.scan_crm_duplicates(uuid, integer)`             | INVOKER  | `postgres` (owner), `service_role`      |

Migration `20270357366735_al513_duplicate_scan.sql` adds the nightly and staff entries. The guard reuses EXECUTE on `private.crm_folded_text(text)` granted by `20270357366663_al2560_columns_step.sql`. It reads only the tenant ID, party ID and legal name of organization profiles. The mailbox trigger records the other parties at that address when a marker is added, while retained pre-AL-513 markers with a null separation list keep their separation from the current holder and fellow retained sharers of that mailbox. The guard reads markers and redirects, checks earlier decisions and inserts review pairs under forced row security. It cannot update or delete candidates. Migration `20270357366736_al513_validate_confidence.sql` validates the wider confidence check after the lock is released.

The worker lists scan IDs only. The service-only view `public.crm_duplicate_scan_anchors` projects just the ID and organization of each row in `private.crm_duplicate_scans` so the invoker wrapper can resolve it without access to the private schema. The guard checks the anchor again in the entered organization and locks the active organization and the scan row. The human command instead locks the caller's live assignment for `admin.crm.manage`. Both take the same organization and donor-pair locks and file only previously undecided pairs.

PostgREST gives each call to `public.scan_crm_duplicates` up to 60 seconds and each staff call to `public.scan_crm_duplicates_now` up to 30 seconds.

For imported people too, the search changes only `donor_merge_candidates` and `crm_duplicate_scans`. Open rows with `people_search` as the first signal leave the import reversible. Resolving one counts as use of both people. A claim or import that files a new pair counts as use immediately. If the search already filed the pair, a later claim adds no row and marks neither person as used.
