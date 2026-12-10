# Delta for Platform Surfaces

## REMOVED Requirements

### Requirement: GraphQL Is A Shared-Record Surface Adapter

**Reason**: The CRM, CMS and database plan retires the donor GraphQL endpoint in
WP4b. No caller of it was found in application code, it is a parallel surface
that carries its own requirements, and it held the role-mutation escalation that
WP0 closes (audit A01, B02). The retirement rests on the plan section 15.1
default "retire", taken under the implementation record (D-07); it is a default
taken, not a fresh owner ruling. If the owner keeps the endpoint, this removal is
withdrawn and its mutations go through the same commands as every other adapter.
**Migration**: Gift begin and Ministry Update reactions keep their shared
commands and their HTTP adapters (`donation-lifecycle`, "Gift Begin Goes
Through The Gift Intake Begin Command", as amended by this change); the HTTP
reaction routes call `react_to_ministry_update`. WP4b removes the endpoint, its
handler and its approved exception in the data-access boundary guide in the
same change, with the comment and reaction command modules that only the
handler called. No comment command runs after that: HTTP comments POST remains
a read-only demo no-op, and `atomic_add_post_comment` stays in the database
until a contract migration drops it (ADR-0120).
