# Delta for Platform Surfaces

## ADDED Requirements

### Requirement: Mission Control CRM Uses Kind-Scoped Lists And Duplicate Review

Mission Control MUST provide the `/crm` route family with kind-scoped lists (`/crm/people`, `/crm/households`, `/crm/organizations`, and `/crm/churches` pinning `org_type = 'church'`) supporting search, filters, URL state, and keyset pagination, plus work queues (`/crm/relationships`, `/crm/duplicates` side-by-side review without merging, `/crm/tasks`). `/crm/activity` is excluded, `/crm/files` and `/crm/settings` are deferred, and legacy `?donor=` URLs MUST NOT remain as aliases.

#### Scenario: Staff searches and filters kind-scoped CRM lists with URL state

- GIVEN a tenant has people, households, and organizations including names with `,`, `%`, `(`, and `)`
- WHEN authorized staff opens `/crm/people`, `/crm/households`, or `/crm/organizations`, applies filters and search, and pages forward
- THEN each route shows only matching records of its kind in the caller's tenant using keyset pagination without corrupting special characters
- AND the filtered, sorted, and paged state is captured in the URL so another authorized teammate opening that URL sees the same query

#### Scenario: Unclassified parties are not silently misclassified into people lists

- GIVEN a tenant has parties whose `party_kind` is `NULL` (not known)
- WHEN staff opens `/crm/people`, `/crm/households`, or `/crm/organizations`
- THEN unclassified parties are not silently labeled as `'person'` and remain distinguishable for explicit classification on `/crm`

#### Scenario: Churches route pins organization records with org_type church

- GIVEN a tenant has churches (`party_kind = 'org'`, `org_type = 'church'`) and non-church organizations
- WHEN authorized staff opens `/crm/churches`
- THEN the list engine displays only organizations with `org_type = 'church'` using the shared list contract

#### Scenario: Staff inspects possible duplicates side by side on /crm/duplicates

- GIVEN a tenant has open `donor_merge_candidates` pairs
- WHEN authorized staff opens `/crm/duplicates`
- THEN each candidate pair displays side-by-side record details and match signals within the tenant
- AND no merge, undo, or shell purge executes from this surface

#### Scenario: Excluded routes, deferred routes, and legacy donor URLs are not served as aliases

- GIVEN Phase 9 rejects `/crm/activity`, defers `/crm/files` (Phase 29) and `/crm/settings` (Phase 11/12), and retires pre-Phase-9 `?donor=` drawer URLs
- WHEN a caller requests `/crm/activity` or a retired `?donor=` URL once the legacy surface is replaced
- THEN no `/crm/activity` route exists and no redirect or alias preserves `?donor=` URL shapes

#### Scenario: Narrow surfaces do not expose staff CRM lists or duplicate queues

- GIVEN a signed-in donor or missionary uses the donor portal or missionary workspace
- WHEN that user navigates their surface
- THEN staff CRM lists, relationships, staff notes, and duplicate queues are unavailable on that surface

### Requirement: One Global Search Finds Every CRM Record

Mission Control MUST offer one global CRM search over party names and donor email and phone. Results MUST be grouped by kind, MUST stay inside the caller's tenant, and MUST NOT show a field the caller cannot read on the record itself.

#### Scenario: Staff finds a record of any kind through global search

- GIVEN a tenant has people, households, organizations, and parties of unknown kind
- WHEN authorized staff enters at least two characters of a name, or of a donor's email or phone
- THEN matching parties of the caller's tenant are returned grouped by kind, with unknown kinds in a group of their own
- AND no result or snippet contains Member Care content, giving-derived facts, or a field the caller cannot read on the record itself

#### Scenario: Special characters and small typing errors still find the record

- GIVEN a tenant has a record named `Smith, Jr. (Bob) 100%` and one named `John Miller`
- WHEN authorized staff searches for `Jr. (Bob) 100%` or for `Jhon Miller`
- THEN the first search matches the characters literally and the second still finds `John Miller`
