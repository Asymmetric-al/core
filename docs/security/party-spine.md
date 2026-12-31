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
| A missionary says that the partner is a person                             | `person`                             | `donor_type`                                                    | —                                           |
| An imported donor explicitly has type individual                           | `person`                             | `import`                                                        | —                                           |
| Staff document a kind                                                      | `person`, `org` or a new `household` | `staff`                                                         | As chosen                                   |

The owner and the guard can write `parties.party_kind` and
`parties.party_kind_source`. Both fields stay NULL when the kind is **not known**.
Once recorded, both are permanent.
An erased receipt no longer names a party and supplies no evidence.
A gift, login, default individual, missing or unknown type, name, spouse or
organization text supplies no evidence.

Add partner records a person only when the missionary chooses Person.
“I don't know yet” and earlier forms send `Individual`, which supplies no
evidence. Both answers store `Individual` for existing readers. The command
keeps the original answer when checking a retry.

`missionary_partner_kinds` returns the kind and organization profile only for
partners the caller can see by name. The workspace shows “Kind not known”
when the party has no kind. First-name matching skips organizations and
households. For a party still awaiting a kind, creation-time church, foundation
or organization donor evidence also rules out a first-name match.

Donor writers supply the party ID on insert. For example,
`public.donor_party_for_insert` finds an existing party or creates one.
The donor trigger records evidence against that ID. For a newly identified
organization only, the profile takes
`donors.organization` once as its legal name, trimmed with blanks mapped to
NULL. Editing donor text, changing `donors.type` or moving a donor never
reclassifies a party, either immediately or on a later fill run.

The original importer omitted `donors.type`, and `donors.type` is mutable. For
any imported donor, the fill and binding trigger read the creation-time type
only from the sealed donor row. The row must match the
binding's tenant, batch, row number, hash, source, external ID and donor ID.
The donor must still belong to that party and batch. A new import records an
explicit individual just before inserting the binding so it can still be
reversed.

In both the [fill](../ops/release-job.md#fill-existing-party-kinds) and the
donor insert trigger, a ministry assignment takes precedence over a donor type.
The fill checks creation receipts after ministry assignments and before donor
types. It skips untouched reversible imports because updating the party
would mark it used. After use or reversal, it reads imported donor types only
from the matching sealed row. If the sealed row has expired and been
removed, the mutable column supplies no evidence. For non-imported donors, the
donor trigger records later `type` and `party_id` updates in
`private.party_kind_donor_exclusions` so subsequent fill runs never treat an
edit or move as creation-time evidence. Removing a sealed row never changes
a kind already recorded. A subsequent relationship or profile edit counts
as use.

When a record has no kind and its creation-time donor evidence (the matching
sealed import row for an imported donor, or an unexcluded stored donor type for
a non-imported donor) says church, foundation or organization, the member, head
and contact commands return `not_a_person` even for a ministry worker. Staff
must first record the person explicitly with `set_crm_party_kind`.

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
covers the commands and their internal functions. The new record types expose no fields through
a surface projection.

## Erasing a person

Beyond `parties`, `donors` and `missionaries`, check household memberships,
the head of each household and organization contacts, including ended
relationships. A household's name or an organization's legal name can also
contain the person's name. Include the household's display name and audit
values in the erasure review. Clearing values for the person's own party
alone leaves the household's history intact.

## Lifecycle, tags and the surviving party

A party starts with `lifecycle_status = 'active'`. The other values are
`inactive`, `archived` or `deceased`. A giving state and a stage of cultivation
belong outside this field. An import withdrawal stays in `import_archived_at`.
It does not change the lifecycle. The `tags` column is a flat text array that
starts empty. Keep contact data out of these fields.

A party starts with a NULL `merged_into_party_id`. Read merged from a non-NULL
pointer, never from a status. The foreign key matches tenant, survivor ID and
kind. The source must have a known kind and cannot point to itself. A new
pointer must name a party that has no pointer of its own. The survivor may
merge later, forming a chain. It cannot be deleted. A pointer marks an
imported survivor as used and cannot name a withdrawn import.
Staff retain the same read
access to archived, deceased and merged parties in their organization.

A merge command uses `tenant_guard.lock_crm_parties` for both parties, then
locks both donors in ID order before writing the pointer and the redirect. A donor redirect requires
READ COMMITTED, two parties of the same known kind and a survivor that
has no redirect of its own. Moving a donor checks every redirect
that names it at either end. A fixed transaction snapshot can miss a new
redirect. At repeatable read or serializable isolation a donor can move only
between parties of the same known kind. Use read committed for other moves.
A change of reference must account for the
subtype, household head and members, organization contacts, donor, ministry
assignment and account links.

For staff, `authz.staff_party_name` shows the trimmed display name at standard
and sensitive levels, with “Name not set” for a blank name. At every other
level, including NULL, it uses the trimmed public alias or “Name withheld”.
The [function grants](function-execute-grants/al-2278-party-lifecycle.md)
give no additional access to party rows.

In general staff lists, a protected person has no visible household connection.
Their row gives no household ID or name. The household counts only members
whose names staff can see. It keeps its own name and can still be found in
search. Other members keep their household connection. Membership and
contact counts follow the same half-open intervals as the rows.

If a merged record or any later record in its merge chain is protected,
the merged record uses its own public alias or “Name withheld”.
Its contact details, tags and household connection stay hidden. Ordering,
cursors, search and filter choices follow the
[same visibility rules](../guides/architecture/crm-party-lists.md).

The demo keeps the original parties and account links. Two additional donors
have open review pairs, one person and one church. Three parties without
donors point to the surviving person, household and church.

Rollback refuses to drop the columns while any party has a survivor, a
lifecycle other than active or at least one tag.

## Staff commands

`create_person` records `person` immediately after creating the party. It
keeps its original answer and single creation event. `create_crm_household`
and `create_crm_organization` insert the kind with the party. A household
gets members and no donor. An organization gets a profile and a donor.
The creation cores use source `import` for identities beginning with
`import/` and `staff` otherwise. The same cleaned request under the same
tenant and operation ID returns the original ID and current state. A different
request returns `identity_used`. Refusals write no receipt.

`update_crm_household` changes its typed name, switches or head. The head
must be an open member. `add_crm_household_member` and
`add_crm_organization_contact` document an unknown person and keep one open
relationship. `end_crm_household_member` clears the head if needed.
`end_crm_organization_contact` closes the contact. Both end commands work
after a merge, archive or import withdrawal. Other edits refuse those records.
An inactive or deceased person can still be a member or contact.

`update_crm_organization` changes the name and profile. It leaves contact
details with the donor. Until the old list is retired, the donor mirrors the
name, legal name and type (`church`, `foundation` or `organization`).
Saving a field again repairs a stale donor copy of that field. The event
uses the donor values for a repair alone and the official values when
both change.
`set_crm_party_kind` documents up to 100 different records. It returns a
`partyId` and outcome per record in request order. An organization starts
with the trimmed legal name from the donor. Without an explicit type it
keeps a church or foundation from creation-time donor evidence. Choosing a
person sets the donor type to `individual`. The audit records any previous
organization type in its original spelling and the cleared value.
An existing kind is permanent and a worker can only be a person.

### Locks and history

The creation cores lock the receipt first. An organization with an email
takes the same address lock as gift settlement. All commands use
`tenant_guard.lock_crm_parties` for the party lock order. It locks parties
without a worker record first, then workers, each in ascending UUID order
with `FOR UPDATE`. A giver who is also a worker can still deadlock with a
settling gift. Commands lock a party before its donor, while
`tenant_guard.post_import_gift` locks the donor first. The fill defaults to
`--batch-size 1` and retries `40P01`, but larger batches lock parties in
plain ID order and can deadlock with a command. In each case PostgreSQL
rolls back one transaction in full.

Commands recheck the parties under lock. They lock a donor before writing
anything that could mark its import as used. Adding or ending a membership,
choosing a head, updating an organization and classifying party kinds require
READ COMMITTED. End commands look up the parties first, then check the same
relationship under lock before changing it.

Each changed record has an event. A household creation also records each
membership. An implicit kind decision and clearing a head each get their own
event. Field names stay on the event. Values go in `private.crm_audit_values`.
Members and contacts appear by ID alone. Staff type the household name.
No member name supplies it.

## Stored relationships

Each organization has its own type catalog. Resolve a type by its key in the
selected organization. Read the forward label from the first party and the
inverse label from the second. A family role describes the first party. An
ordinary active pair can occur only once per type, in either direction.
A type with a vocabulary requires one of its roles. Other types take no role.

Support, household membership and organization contacts come from their
own records. The catalog excludes their keys. A partner organization has
the `partner` tag on its party. Gifts and asks stay outside this graph.

Only staff of the selected organization can read the stored graph. The
[three internal writers](function-execute-grants/al-607-stored-relationships.md)
run inside an entered command. The caller supplies the actor profile, a
fresh audit event UUID and the source surface. The writers return an
`outcome` and include `relationshipId` on success. A null date means now.
The writers refuse future and infinite dates with `date_not_accepted`.
An end or role change locks the relationship after both parties.
If a merge moved either end while the writer waited for those locks, the
writer returns `unknown_relationship`. The caller retries the same call.
A merge can move a party on an open or ended row. It leaves the other party
and the recorded role alone, even if that party was archived or the role
was retired.
An ended relationship cannot reopen. A merge may change only its two party
columns, leaving even `updated_at` untouched. The merge must resolve links
between the two records, duplicate open links and competing primaries.
Even in replica mode, tenant deletion clears the catalog and refuses to
remove an organization with any relationship history.
Rollback refuses stored history or a changed, added or missing type.

A staff assignment requires an account link and a live staff membership in
the same organization. It grants no access. Losing membership leaves the
history intact. A staff member may hold several roles and share a role
with others. Each target can have at most one active primary. Change the
primary alone in place. The writer can clear it after a colleague leaves
or a record is archived or merged. Changing a staff role ends that exact
assignment and creates its replacement at the same instant. The new row
takes the requested primary mark or keeps the old mark if the caller passes
`NULL`.
The response includes `previousRelationshipId`. The supplied event ID goes
on the replacement and the end gets its own event. A conflict rolls back
both changes. Ordinary role changes keep the original edge ID.
