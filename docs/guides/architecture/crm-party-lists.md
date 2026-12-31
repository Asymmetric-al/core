# CRM party lists

## Decision for #611, 28 December 2026

Use the stable SQL function `public.crm_party_rows(uuid, text, boolean)` with the caller's privileges. The database gate forbids granting authenticated users access to a view, including an invoker view. PostgreSQL can inline this function so the caller's filters, order and limit reach the tables. All application names are schema qualified. A function-level `SET`, security definer rights or volatility would prevent inlining. The database tests check both the catalog and the plan.

The API and the database require staff with `admin.crm.manage`. The request's selected assignment supplies the tenant. Row security still applies. The list key is the party ID. The optional `donorId` links to the donor record. The separate `/api/admin/crm/records` endpoint keeps its donor keys for existing consumers.

## Reading a page

`GET /api/admin/crm/parties` accepts these query parameters once each. An unknown or repeated parameter returns HTTP 400.

| Parameter | Meaning                                                                                                                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scope`   | Defaults to `all`. The other choices are `people`, `organizations`, `churches` and `households`. Organizations include churches. An unknown kind appears only in All records, as “Kind not known”. |
| `q`       | Searches shown name, organization legal name, email and preferred phone literally. Phone queries with 2+ digits also ignore phone formatting. Over 100 characters after trimming returns HTTP 400. |
| `filter`  | A JSON filter group from the definition below. Omit for all rows in scope. The server applies the route scope outside the group with AND.                                                          |
| `sort`    | `name` by default, or `kind`, `lifecycleStatus`, `lastTouchAt`, `createdAt`, `hasLogin`, `isWorker`.                                                                                               |
| `dir`     | `asc` by default, or `desc`. Party ID breaks ties in the same direction. Nulls come last in either direction.                                                                                      |
| `limit`   | A positive whole number. Defaults to 50 and caps at 100.                                                                                                                                           |
| `after`   | The preceding page's `nextCursor`. Reset it when the query changes.                                                                                                                                |

The response contains `rows`, `limit`, `hasMore` and `nextCursor`. The server reads one extra row to detect another page. The cursor encodes the last returned row's sort value and party ID with its field, direction and scope in base64url JSON. The API rejects a cursor longer than 2,048 characters, an invalid cursor or a different order or scope with HTTP 400. It checks authorization and scope on every request.

**Count decision.** Omit total counts and badges. Display the loaded row count followed by “+” when more rows exist. The table should retain at most 20 pages (1,000 rows at the default size) and use earlier cursors to page back.

`GET /api/admin/crm/parties/facets` accepts only `scope`. It returns distinct `kinds`, `orgTypes`, `lifecycleStatuses` and up to 500 sorted, nonblank `tags` in that scope. The `orgTypes` array includes null exactly when an organization in scope has no known type. People and households contribute no organization types. These choices are independent of the current search and filter.

`POST /api/admin/crm/parties/kind` records a final kind (`person`, or `org` with an optional organization type) for up to 100 unclassified parties in the caller's selected organization through `set_crm_party_kind`, returning one ordered outcome per party ID.

## Visible data

- The list shows, sorts and searches only the first 200 characters of each party’s display name.
- `donorId` is null when a person has no donor record or the list hides their own name.
- `authz.staff_party_name` supplies the shown name, including the household name. For protected parties, only the alias or “Name withheld” participates in name sorting, paging and search. Email, phone, location and tags are null. These rows contribute no tags to facets.
- Search checks only the phone shown. The first number left after trimming whitespace wins, in order of phone, mobile and work phone. Search also checks an organization’s legal name when its name is visible.
- A general list shows no household connection for a protected person. The person’s household ID and name are null, and the household’s count includes only members whose names are visible. The household keeps its own row and remains searchable by its own shown name. Other members keep their connections.
- A membership or organization contact counts from its start up to, but excluding, its end. A missing end leaves it open. Login and worker flags come from account links and missionary records. The nullable `workerId` is the assignment ID (`missionaries.id`) used by `/workers/[assignmentId]`.
- If a merged record or any later record in its merge chain is protected, the merged row follows the same restrictions and uses its own alias or “Name withheld”. A merge takes precedence over an archived import. Other rows retain the party lifecycle. The list function owns that decision for rows and facets.
- `lastTouchAt` is the later party or donor update. `nextTaskSummary` stays null and cannot be sorted until tasks can reference a party (#618). No giving data enters the contract.

## Shared definition

`partyDefinitionSchema` in `packages/database/types/crm-parties.ts` defines version 1. It accepts `filters`, exactly one `{field, dir}` in `sort`, one or more distinct known column IDs in `columns` and a `viewType` of `table` or `board`. Each group contains either an `and` array or an `or` array. The root may be an empty AND. Groups can nest three levels deep, with at most 50 predicates in total. Each predicate has `field`, `op` and `value`. A list of values may contain up to 50 distinct entries. A negative filter keeps rows with no value unless the filter explicitly excludes null. Timestamps use years 0001 through 9999 and UTC or an offset of at most 15 hours and 59 minutes.

| Fields                               | Operators         | Values                                                                         |
| ------------------------------------ | ----------------- | ------------------------------------------------------------------------------ |
| `kind`, `orgType`, `lifecycleStatus` | `in`, `notIn`     | Nonempty array of allowed values. Kind and organization type also accept null. |
| `tags`                               | `any`, `none`     | Nonempty array of literal tags                                                 |
| `portal`, `worker`                   | `is`              | Boolean                                                                        |
| `createdAt`, `lastTouchAt`           | `after`, `before` | ISO date and time with UTC or a numeric offset                                 |

## Query plans

The tenant, kind and ID index supports ascending kind order with nulls last. The tenant, creation time and ID index supports both time directions. Name order uses the visible name, which can depend on the security level of another party in the merge chain. The list consults `authz.staff_named_merges` only for rows with a survivor pointer.

For ordinary pages, PostgreSQL looks up donor details and household memberships by key after the page limit. Search checks the shown name and matching donor contacts. For an organization it also checks the legal name on that organization’s own profile. The visibility rule applies before a contact or legal name can qualify a row.

The third SQL argument, `p_join_touch`, defaults to false. Only the list service sets it to true, for a sort or filter on `lastTouchAt`. This reads donor timestamps in one pass and shares that pass with contact search. Both paths return the later of the required party timestamp and the optional donor timestamp.

The plan tests use a staff assignment with 100,000 parties, 95,000 donors, 10,000 organizations and 4,000 memberships. They pass a JSON request body through the same lateral joins as PostgREST and check how often each lookup runs for paging, sorting and search. They also check the indexed page lookups, source scans for search, and merge work with zero and 5,000 pointers.

## Saved views

Use the existing `/api/admin/crm/table-preferences` routes. Pass the table ID explicitly. Omitting it selects gift history. A party definition requires one of the five list IDs below.

| Scope           | Table ID            | First view           | Third view          |
| --------------- | ------------------- | -------------------- | ------------------- |
| `all`           | `crm.records`       | Active records       | Kind not known      |
| `people`        | `crm.people`        | Active people        | Archived and merged |
| `churches`      | `crm.churches`      | Active churches      | Archived and merged |
| `organizations` | `crm.organizations` | Active organizations | Archived and merged |
| `households`    | `crm.households`    | Active households    | Archived and merged |

The second view is Recently changed, ordered by `lastTouchAt` descending. Each organization gets its own set of 15 built-in views. Both the migration and the new organization trigger call `private.seed_crm_party_views`. A unique key on organization, table and system key makes repeated calls safe. Deleting the organization removes its list views, choices and the audit entries for those list defaults. This cleanup also runs in replica mode.

- `GET /views?tableId=crm.people` returns `tableId`, `views`, `defaultViewId`, `userDefaultViewId`, `tenantDefaultViewId` and `canManageTenantDefaults`. The last two IDs identify the caller’s choice and the organization’s built-in choice. Each is null unless the caller can read that view. The first matching choice wins in this order — the caller’s own choice, the organization’s built-in choice, then the first built-in view. A missing ID falls through to the next choice. Built-in views come first in position order, then the caller's private views. Use the selected view's `definition.filters` for `filter`, its first sort entry for `sort` and `dir`, and the route's own scope for `scope`.
- `POST /views` takes `tableId`, `name` (1–80 characters, including at least one visible character) and `definition` (at most 64 KiB of JSON text in PostgreSQL). Optional fields are `position` (a positive integer or null), `visibility` (private) and `isDefault`. The response includes the saved `view`. The database serializes creates for each owner and list. A 101st view gets HTTP 409 with `view_limit`.
- `PUT /views/{id}` takes `tableId`, `expectedUpdatedAt` and the fields to change. Pass back the exact `updatedAt` string, including fractional seconds. The command locks the row before comparing. A change or deletion in another tab gives HTTP 409 with `view_changed`.
- `PUT` at the preferences root with `tableId` and `activeViewId` selects an own or built-in view. Pass null to reset. The choice applies only to that person. `DELETE /views/{id}?tableId=crm.people` removes an own view. Deleting the chosen view restores the organization’s choice or the first built-in view.
- `PUT /tenant-default` with `tableId` and `activeViewId` chooses a built-in view of this list for the organization. Pass null to reset. This requires `crm.gift_history.manage_view_defaults` in addition to CRM access. Gift-history delegates receive no extra access here. The command uses the existing per-list lock and records the before and after values in `crm_table_preference_audit_events`. The caller’s private view gets `view_sharing_unavailable`. A colleague’s private view, a view from another list or organization and a missing ID all return 404.
- Changing a built-in view, sharing with a team or everyone, and requesting a board get HTTP 403 with `system_view`, `view_sharing_unavailable` and `board_unavailable` respectively.

The API checks the definition with `partyDefinitionSchema` before saving it and on every read. Create and update also refuse a filter longer than 8,000 characters as URL-encoded for `filter` with HTTP 400 (`partyFilterFitsInUrl`), while leaving any earlier stored view readable and deletable. The optional `keepVisible` array names the selected columns that stay visible on narrower screens, with no duplicates. The database stores that definition directly in `crm_table_named_views.settings`. If a stored definition no longer passes, the view returns `definition: null`, `code: "view_unusable"` and “This view can't be used any more”. Show a notice and use the first usable built-in view. Never silently drop the filter.

The rollback locks the organization, view and preference tables before it checks for data. It refuses a downgrade while any personal party view, active personal choice or organization default row remains, including a reset default. Preserve these settings before rollback or repair forward.

## Mission Control lists

The shared CRM layout keeps navigation in place across All records, People, Churches, Organizations and Households. Each page selects its scope on the server. The client sends it separately from editable filters. All records opens with active records, like the other four lists; clearing the filters shows all records. The list and its saved views load independently. If views fail to load, the list still accepts filters, search, ordering and paging; if the address names a view without readable filters, the page explains that it is showing active records and offers Retry views. On a plain address the server chooses the default without rewriting the URL. Built-in views and untouched private views follow the route’s responsive column priorities. A private view stores the full column list, including columns shown by the sort or filters unless you hide them. The address carries only differences. A column turned on by hand stays visible after saving, even on a narrower screen or after removing a filter or order that also showed it. Picking a column while a private view loads preserves the other columns the owner hid. The name stays visible, and the ordered column stays visible as long as nobody hides it by hand. Phone cards omit the column menu.

The address uses `view` for the chosen ID, `q` for the search, `filter` for a JSON group, `sort` for the field and direction, `columns` for column differences (for example `phone,-email`; empty clears a view’s differences; missing follows the view), `edited=1` for unsaved edits to a private view and `after` for the cursor. An explicit empty AND clears a default filter. The link omits filters and order that match a built-in view. For a private view, the link includes the effective filters and order so a colleague can reproduce the list without permission to read the view. It never includes the private view’s name. Without `edited=1`, opening one’s own private link shows the view as saved today and corrects any outdated copy in place. Saving updates the cached views and clears `edited` and `columns` from the current address when the changes match the saved view. Search text stays in the address when saving or deleting a view. After Save, the first Back returns to the state before the edit and shows the saved view. Save as new adds the new view ID, filters and order together. Back then restores the previous list, including its column choices. A late response leaves a different address alone.

With no valid view ID, an address that sets `filter`, `sort` or `columns` starts from the first built-in view. Opening a plain link or one with only `q` or `email` uses the reader’s default. Typing a search on a plain list adds the chosen view to the link so a colleague sees the same filters and order. If the views are still loading, the search text appears first and the view follows when the read or retry succeeds. When a private link opens with `edited=1` and differs from the saved view, a warning names the view that Save replaces. Searching keeps the warning until the owner changes a filter, the order or a column. Searching during load or Retry views also leaves the linked view’s filters and order intact. A view ID the caller cannot read shows those filters with a notice, or falls back to the first built-in view (ignoring sort, columns and cursor) when the link has no readable filters. An unreadable `filter` parameter always shows a notice instead of falling back silently. An unusable saved view stays chosen in the menu so its owner can delete it, while the list shows the first built-in view.

A legacy board link opens the table. Find in CRM links from Support set `email` and an empty filter so the search includes archived records. Typing replaces the current history entry after a short delay. Filter, sort and view changes add entries. Each change starts at the first page.

The shared `DataGridPanel` uses party IDs for table rows and phone cards. The address follows the page containing the first visible record. A copied address starts there. **Show earlier records** loads a previously visited page by cursor or returns to the start when the address has no earlier history. A window holds up to 20 pages of 50 rows. At that limit, automatic loading stops. **Show the next records** adds a history entry and focuses the first row in the next window. The count covers loaded records only.

Opening a donor sets `donor` on the current route. The drawer retrieves the donor separately. The donor report also uses its own endpoint and ignores list filters. The engine withholds the donor ID when it hides a person’s own name. Without a donor ID, rows open the assignment identified by `workerId` or link to relationships if they have no assignment. Every list label uses the name returned by the party projection.

## CRM tasks work queue (`/crm/tasks`)

`/crm/tasks` shares the persistent CRM layout, `DataGridPanel`, URL-as-state, and keyset-pagination contract for open CRM work assigned to the signed-in staff member (`My tasks`, default) or across the organization (`All tasks`).

- **Database boundary.** `public.crm_task_rows(p_tenant_id, p_term)` is `SECURITY INVOKER` and requires `admin.crm.manage` in the selected organization. It reads caller-visible rows from `public.mission_control_attention_items` (preserving existing per-`issue_type` capability RLS for finance and payment-account items, excluding synthetic rows without a `task_id`, `crm_post_failed`, and `member_care%`), deduplicates per `task_id`, and joins `tenant_guard.crm_task_assignments(p_tenant_id)` (`SECURITY DEFINER`, reusing `tenant_guard`'s existing read scope with zero broadened table grants) for open/`in_progress` status, `due_at`, and `assigned_to_me` / `is_assigned` booleans. Raw operational descriptions and `details` never enter the projection.
- **API and UI contract.** `GET /api/admin/crm/tasks` accepts `scope` (`mine` | `all`), `q` (literal `, % ( )` search over full projected summary and issue type), `filter` (JSON group over `urgency` and `status`, with `mine` structurally pinned via outer `AND`), `sort` (`urgency`, `dueAt`, `lastSeenAt`, `firstSeenAt`, `summary`), `dir`, `after`, and `limit` (default 50, max 100). `summary` sorting uses the bounded 200-character `summary_sort` key with deterministic `task_id` tie-breaking so cursors always stay within 2,048 characters while preserving the full `summary` text in every row. `partyId` and `partyName` remain `null` and the `Record` (`party`) column stays hidden by default (rendering empty placeholders if revealed) until `#618` links tasks to parties. No board UI or task mutations ship on this route before `#618`.
