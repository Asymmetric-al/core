# Delta for Platform Boundaries

## ADDED Requirements

### Requirement: CRM Party Model Owns Operational People And Links Adjacent Truth

Within the operational layer, Asym Postgres MUST own the CRM party, graph, party-keyed note, activity, and audit records, and Twenty CRM stays retired. The people and relationship model MUST link to gift, receipt, statement, CMS, and communication records and MUST NOT become their write authority. Tenant isolation MUST use composite keys, ENABLE and FORCE RLS, and guarded commands; `withTenant` takes no new callers.

#### Scenario: CRM links to adjacent domain truth without owning it

- GIVEN a CRM party has associated gifts, receipts, statements, public CMS pages, or outbound communications
- WHEN Mission Control displays those domains in CRM context
- THEN CRM references the owning domain's records by key or read model
- AND the people and relationship model never becomes the write authority for financial, receipt, statement, CMS, or communication records
- AND the accepted ownership split between operational truth and public content stays in force

#### Scenario: New CRM writes use guarded commands rather than withTenant

- GIVEN a staff action or worker job creates or updates a party, subtype, or relationship
- WHEN the mutation executes against Asym Postgres
- THEN it runs through a guarded SQL command in the command lane of `docs/security/tenant-guard.md` under composite keys and FORCE RLS
- AND it adds no new caller to `withTenant`

#### Scenario: A CRM change commits with its audit and activity or not at all

- GIVEN an authorized staff member changes a party, household, organization, contact, relationship, or note
- WHEN the guarded command commits
- THEN the change, its `crm_audit_events` row, and the `crm_activity_events` row it requires are stored in one transaction
- AND when the audit write or the activity write fails, none of the three is stored

#### Scenario: Derived relationships and display roles never cross the authorization boundary

- GIVEN a party has stored relationships, derived supports or household edges, or derived display roles
- WHEN an authorization decision runs on any surface
- THEN a membership-backed request uses the selected active assignment from `authz.memberships` and the existing capability, tenant, Legal Entity, subject, purpose, and projection checks
- AND public, service, and operator requests keep their own admission rules
- AND CRM relationships and derived display roles never widen data visibility or grant portal access

#### Scenario: Member Care and raw payment details stay outside CRM boundaries

- GIVEN a worker has a Member Care record or a donor has a payment method on file
- WHEN staff accesses CRM lists, search, relationships, or payment metadata panels
- THEN no Member Care content or case existence leaks into CRM
- AND staff never enters raw card or bank-account details into any Asym-rendered surface
