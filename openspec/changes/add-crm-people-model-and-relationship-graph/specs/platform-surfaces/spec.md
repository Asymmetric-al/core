# Delta for Platform Surfaces

## ADDED Requirements

### Requirement: Mission Control CRM Uses Kind-Scoped Lists And Duplicate Review

`/crm` MUST list every party the caller can read, with a filter for records whose kind is not known. `/crm/people`, `/crm/households`, `/crm/organizations`, and `/crm/churches` (pinning `org_type = 'church'`) MUST share its list engine with search, filters, URL state, and keyset pagination. `/crm/duplicates` MUST open the shared comparison without merging. `/crm/relationships` and `/crm/tasks` are work queues. `/crm/activity` is excluded; `/crm/files` and `/crm/settings` are deferred.

#### Scenario: Staff searches and filters kind-scoped CRM lists with URL state

- GIVEN a tenant has people, households, and organizations including names with `,`, `%`, `(`, and `)`
- WHEN authorized staff opens `/crm/people`, `/crm/households`, or `/crm/organizations`, applies filters and search, and pages forward
- THEN each route shows only matching records of its kind in the caller's tenant using keyset pagination without corrupting special characters
- AND the filtered, sorted, and paged state is captured in the URL so another authorized teammate opening that URL sees the same query

#### Scenario: Unclassified parties are not silently misclassified into people lists

- GIVEN a tenant has parties whose `party_kind` is `NULL` (not known)
- WHEN staff opens `/crm/people`, `/crm/households`, or `/crm/organizations`
- THEN unclassified parties are absent from these lists and are never labeled as a person
- AND `/crm` lists them with the kind "Not known" and offers a filter for them

#### Scenario: Churches route pins organization records with org_type church

- GIVEN a tenant has churches (`party_kind = 'org'`, `org_type = 'church'`) and non-church organizations
- WHEN authorized staff opens `/crm/churches`
- THEN the list engine displays only organizations with `org_type = 'church'` using the shared list contract

#### Scenario: Staff inspects possible duplicates side by side on /crm/duplicates

- GIVEN a tenant has open `donor_merge_candidates` pairs that the caller may see
- WHEN authorized staff opens `/crm/duplicates` and one of the pairs
- THEN the pair opens in the one comparison that the Phase 4 merge workbench uses
- AND opening and comparing a pair executes no merge, undo, or shell purge

#### Scenario: Excluded and deferred routes are not served

- GIVEN Phase 9 rejects `/crm/activity` and defers `/crm/files` (Phase 29) and `/crm/settings` (Phase 11/12)
- WHEN a caller requests one of these addresses
- THEN no such route exists

#### Scenario: Narrow surfaces do not expose staff CRM lists or duplicate queues

- GIVEN a signed-in donor or missionary uses the donor portal or missionary workspace
- WHEN that user navigates their surface
- THEN staff CRM lists, relationships, staff notes, and duplicate queues are unavailable on that surface

### Requirement: Every CRM Record Has One Canonical Page

Each kind MUST have a canonical detail route `/crm/<kind>/[id]` that renders one shared record shell. From a list the same shell MUST open in an intercepting drawer, and on direct navigation or refresh it MUST render as a full page. A record whose kind is not known MUST open in the same shell. URL shapes from before Phase 9, such as `?donor=`, MUST NOT remain as redirects or aliases.

#### Scenario: A record opens as a drawer from a list and as a page from its address

- GIVEN authorized staff can read a person, a household, an organization, and a record whose kind is not known
- WHEN staff opens one of them from a list, and then opens the same address directly or refreshes it
- THEN the list opens the record shell in a drawer, and the direct address renders the same shell as a full page
- AND closing the drawer returns to the same list state

#### Scenario: A record that the caller cannot read looks like one that does not exist

- GIVEN a party of tenant B, or a party that the caller cannot read
- WHEN staff of tenant A opens its address
- THEN the answer is the same as for an address without a record

#### Scenario: Old URL shapes end with the surface they belong to

- GIVEN the CRM surface from before Phase 9 has been replaced
- WHEN a caller opens one of its URL shapes, such as `?donor=`
- THEN no redirect or alias leads from it to a record

### Requirement: One Global Search Finds Every CRM Record

The existing Mission Control Cmd-K palette MUST offer one CRM record search over party names and donor email and phone, and MUST keep its navigation and fund search. The caller's recent, still readable records MUST come first. Results MUST be grouped by kind within the caller's tenant. Member Care and giving-derived facts MUST stay out of index, matching, ranking, and snippets. A field outside the caller's record projection MUST NOT produce a match or disclose a record.

#### Scenario: Staff finds a record of any kind through global search

- GIVEN a tenant has people, households, organizations, and parties of unknown kind
- WHEN authorized staff enters at least two characters of a name, or of a donor's email or phone
- THEN matching parties of the caller's tenant are returned grouped by kind, with unknown kinds in a group of their own
- AND no result or snippet contains Member Care content, giving-derived facts, or a field the caller cannot read on the record itself

#### Scenario: The caller's recent records come first

- GIVEN two staff members of one tenant have opened different records, and one of these records is no longer readable for the one who opened it
- WHEN each of them opens the palette or searches for a name that matches several records
- THEN each sees the matching records that they opened recently before the others
- AND the record that is no longer readable is absent

#### Scenario: A hidden field never produces a match

- GIVEN a record holds a value that the caller cannot read on the record itself
- WHEN the caller searches for that value
- THEN the record is not returned because of it
- AND count, order, and highlighting give no hint that the value exists

#### Scenario: Special characters and small typing errors still find the record

- GIVEN a tenant has a record named `Smith, Jr. (Bob) 100%` and one named `John Miller`
- WHEN authorized staff searches for `Jr. (Bob) 100%` or for `Jhon Miller`
- THEN the first search matches the characters literally and the second still finds `John Miller`
