# CRM party lists

## Decision for #611, 28 December 2026

Use the stable SQL function `public.crm_party_rows(uuid, text)` with the caller's privileges. The database gate forbids granting authenticated users access to a view, including an invoker view. PostgreSQL can inline this function so the caller's filters, order and limit reach the tables. All application names are schema qualified. A function-level `SET`, security definer rights or volatility would prevent inlining. The database tests check both the catalog and the plan.

The API and the database require staff with `admin.crm.manage`. The request's selected assignment supplies the tenant. Row security still applies. The list key is the party ID. The optional `donorId` links to the donor record. The separate `/api/admin/crm/records` endpoint keeps its donor keys for existing consumers.

## Reading a page

`GET /api/admin/crm/parties` accepts these query parameters.

| Parameter | Meaning                                                                                                                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scope`   | Defaults to `all`. The other choices are `people`, `organizations`, `churches` and `households`. Organizations include churches. An unknown kind appears only in All records, as “Kind not known”. |
| `q`       | Trimmed literal search across the shown name, organization legal name, email and preferred phone.                                                                                                  |
| `filter`  | A JSON filter group from the definition below. Omit for all rows in scope. The server applies the route scope outside the group with AND.                                                          |
| `sort`    | `name` by default, or `kind`, `lifecycleStatus`, `lastTouchAt`, `createdAt`.                                                                                                                       |
| `dir`     | `asc` by default, or `desc`. Party ID breaks ties in the same direction. Nulls come last in either direction.                                                                                      |
| `limit`   | Defaults to 50, capped at 100.                                                                                                                                                                     |
| `after`   | The preceding page's `nextCursor`. Reset it when the query changes.                                                                                                                                |

The response contains `rows`, `limit`, `hasMore` and `nextCursor`. The server reads one extra row to detect another page. The cursor encodes the last returned row's sort value and party ID with its field, direction and scope in base64url JSON. The API rejects an invalid cursor or a different order or scope with HTTP 400. It checks authorization and scope on every request.

**Count decision.** Omit total counts and badges. Display the loaded row count followed by “+” when more rows exist. The table should retain at most 20 pages (1,000 rows at the default size) and use earlier cursors to page back.

`GET /api/admin/crm/parties/facets` takes the same `scope`. It returns distinct `kinds`, `orgTypes`, `lifecycleStatuses` and up to 500 sorted, nonblank `tags` in that scope. These choices are independent of the current search and filter.

## Visible data

- `authz.staff_party_name` supplies the shown name, including the household name. For protected parties, only the alias or “Name withheld” participates in name sorting, paging and search. Email, phone, location and tags are null. These rows contribute no tags to facets.
- The preferred phone is the first nonblank phone, mobile or work phone. Login and worker flags come from account links and missionary records. Household membership, member counts and organization contact counts use open relationships.
- A merge takes precedence over an archived import. Other rows retain the party lifecycle. The list function owns that decision for rows and facets.
- `lastTouchAt` is the later party or donor update. `nextTaskSummary` stays null until tasks can reference a party (#618). No giving data enters the contract.

## Shared definition

`partyDefinitionSchema` in `packages/database/types/crm-parties.ts` defines version 1. It accepts `filters`, exactly one `{field, dir}` in `sort`, column IDs in `columns` and a `viewType` of `table` or `board`. Each group contains either an `and` array or an `or` array. The root may be an empty AND. Groups can nest three levels deep, with at most 50 predicates in total. Each predicate has `field`, `op` and `value`.

| Fields                               | Operators         | Values                                                                         |
| ------------------------------------ | ----------------- | ------------------------------------------------------------------------------ |
| `kind`, `orgType`, `lifecycleStatus` | `in`, `notIn`     | Nonempty array of allowed values. Kind and organization type also accept null. |
| `tags`                               | `any`, `none`     | Nonempty array of literal tags                                                 |
| `portal`, `worker`                   | `is`              | Boolean                                                                        |
| `createdAt`, `lastTouchAt`           | `after`, `before` | ISO date and time with UTC or a numeric offset                                 |

## Query plans

The tenant, kind and ID index and the tenant, creation time and ID index serve ordered pages. A full shown-name index can exceed the B-tree key limit for existing unbounded names and could block writes. The list sorts the shown values directly. The search term is prepared once. The database tests exercise these paths with 100,000 parties under an authenticated staff assignment and check that per-row count and login probes stay bounded by the page.
