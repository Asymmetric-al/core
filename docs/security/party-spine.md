# Party kinds and relationships

A CRM record is a party, one row of `public.parties`.
[ADR-0247](../adr/0247-party-model-topology-for-crm-depth.md) describes the
people model. A person is a party directly. A household or an organization has a row
in `households` or `org_profiles` with the same tenant and ID. A generated kind
in each foreign key checks the kind of its target. No subtype holds an address,
phone number or email. The head is the future address-of-record reference.
There is no separate person ID or new login binding.

## Which facts count

| Evidence                                                                   | Kind                                 | Source                                                          | Organization type                           |
| -------------------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------- | ------------------------------------------- |
| A ministry assignment names the party                                      | `person`                             | `ministry`                                                      | —                                           |
| A `crm_person_receipts` row names the party in the same tenant (fill only) | `person`                             | `import` if `identity` starts with `import/`, otherwise `staff` | —                                           |
| A donor is created as church, foundation or organization, in any case      | `org`                                | `import` with an import batch ID, otherwise `donor_type`        | `church`, `foundation` or NULL respectively |
| An imported donor explicitly has type individual                           | `person`                             | `import`                                                        | —                                           |
| Staff document a kind                                                      | `person`, `org` or a new `household` | `staff`                                                         | As chosen                                   |

Only the owner can write `parties.party_kind` and `parties.party_kind_source`
directly. Both fields stay NULL when the kind is **not known**. Once
recorded, both are permanent. `tenant_guard.create_person` does not yet
record a kind. The fill uses its creation receipt to identify a person.
An erased receipt no longer names a party and supplies no evidence.
A gift, login, default individual, missing or unknown type, name, spouse or
organization text supplies no evidence.

Donor writers supply the party ID on insert. For example,
`public.donor_party_for_insert` finds an existing party or creates one.
The donor trigger records evidence against that ID. For a newly identified
organization only, the profile takes
`donors.organization` once as its legal name, trimmed with blanks mapped to
NULL. Editing donor text or moving a donor never reclassifies a party.

The [fill](../ops/release-job.md#fill-existing-party-kinds) uses the
stored donor type as historical evidence. A ministry assignment takes
precedence over a creation receipt, and both take precedence over a donor
type. The job skips reversible imports because updating the party would mark
it used.
A new import records its facts before the binding exists, so the whole import
can still be reversed. A subsequent relationship or profile edit counts as use.

## Boundaries

A household must start as a household. It cannot be a donor, even after a donor
moves. Members keep their own identities and gifts. Memberships use half-open
intervals across all households of a person. The active predicate is
`started_at <= now() AND (ended_at IS NULL OR ended_at > now())`.
End memberships and organization contacts by setting `ended_at`. Keep their
history. Membership writes require READ COMMITTED so that the overlap check
sees changes committed while it waited for another writer. The head is a
person, separate from the membership role. Both levels
of include flags are reserved for naming and greetings. Contacts carry no
credit, payment or receipt rights. Neither relationship grants portal access
or any other permission.

Staff can read these relationships only in the selected organization.
[The grant contract](tenant-guard.md#party-kinds-and-relationships-al-570)
covers the owner-only functions. The new record types expose no fields through
a surface projection. There is no merge or redirect here. Future merges must
exclude parties with unknown kinds. They must account for the subtype,
household head and members, organization contacts, donor, ministry assignment
and account links before moving a reference.

## Erasing a person

Beyond `parties`, `donors` and `missionaries`, check household memberships,
the head of each household and organization contacts, including ended
relationships. A household's name or an organization's legal name can also
contain the person's name.
