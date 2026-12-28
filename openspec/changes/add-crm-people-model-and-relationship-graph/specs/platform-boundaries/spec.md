# Delta for Platform Boundaries

## ADDED Requirements

### Requirement: CRM Party Model Owns Operational People And Links Adjacent Truth

Asym Postgres MUST own CRM truth through `public.parties`, the relationship graph, party-keyed notes and activity, and CRM audit, while Twenty CRM stays retired. CRM MUST link to, and MUST NOT own, gift, receipt, statement, CMS, or communication truth. Tenant isolation MUST use composite keys, ENABLE and FORCE RLS, and guarded commands; `withTenant` takes no new callers.

#### Scenario: CRM links to adjacent domain truth without owning it

- GIVEN a CRM party has associated gifts, receipts, statements, public CMS pages, or outbound communications
- WHEN Mission Control displays those domains in CRM context
- THEN CRM references the owning domain's records by key or read model
- AND CRM never becomes the write authority for financial, receipt, statement, CMS, or communication truth

#### Scenario: New CRM writes use guarded commands rather than withTenant

- GIVEN a staff action or worker job creates or updates a party, subtype, or relationship
- WHEN the mutation executes against Asym Postgres
- THEN it runs through a guarded SQL command in the command lane of `docs/security/tenant-guard.md` under composite keys and FORCE RLS
- AND it adds no new caller to `withTenant`

#### Scenario: Derived relationships and display roles never cross the authorization boundary

- GIVEN a party has stored relationships, derived supports or household edges, or derived display roles
- WHEN an authorization decision runs on any surface
- THEN `authz.memberships` alone grants permissions
- AND derived CRM relationships or roles never widen data visibility or grant portal access

#### Scenario: Member Care and raw payment details stay outside CRM boundaries

- GIVEN a worker has a Member Care record or a donor has a payment method on file
- WHEN staff accesses CRM lists, search, relationships, or payment metadata panels
- THEN no Member Care content or case existence leaks into CRM
- AND staff never enters raw card or bank-account details into any Asym-rendered surface
