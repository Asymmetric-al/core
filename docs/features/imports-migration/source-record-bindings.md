# Source record bindings

A Source Record Binding links one source record to the Asym record it became
(decision 17 of the [Phase 30 specification](../../prds/sitestacker-parity/phase-30-imports-migration.md)).
Issue #2554 built the source namespaces and the ports. **No real binding is
written yet.** On 2026-12-31 (`#4230`), the
[Phase 1 ownership matrix](../../prds/sitestacker-parity/phase-01-source-of-truth-ownership-matrix.md)
settled the unified outside-record link shape across Phases 4, 9, 30, and 31 on
generalized `public.crm_record_links` owned by Phases 4 and 9 behind sole
command `recordExternalRecordLink` (founder-confirmed 2026-12-31 on `#4230` / PR `#4328`);
its owner has not yet landed the generalization migration or live adapter.

The code is in `packages/api/src/admin/imports-migration`:

| File                      | What it holds                                                                  |
| ------------------------- | ------------------------------------------------------------------------------ |
| `source-namespaces.ts`    | Registers a source namespace and reads one, for a person with `imports.commit` |
| `source-binding-ports.ts` | The types of the ports below                                                   |
| `source-bindings.ts`      | Writes a binding, looks a source ID up, and reads where a record came from     |
| `import-sources.ts`       | Looks up the source IDs of one People import and prepares their bindings       |
| `import-matcher.ts`       | Decides which person a row of a People import matches                          |
| `row-writer.ts`           | Asks the owner to write one row, and says what became of it                    |

## Source namespace

A namespace is one organization, environment, source system, installation or
provider account, and mode. `mode` is `live` or `test`: whether the source
account itself is a live or a test account. The database sets the environment.
Case counts in an installation. A namespace never changes.

A request names a namespace by its ID. The organization, the acting person and
the run come from the server. A request that carries one of them is refused.

## Ports

The adapters of these ports belong to the owners. Until then `LIVE_OWNERS` is
`undefined`, and every write, lookup and provenance read answers
`no_real_carrier`. A lookup must not answer `unbound` instead, because an import
would then create the record a second time.

- **Binding command** (`bindingCommand.record`, D9). Append-only and audited.
  The key is the namespace, record family, source ID and role. The role is the
  field `bindingRole`: what the target is for the source row, never a person's
  role in Core. In one transaction it answers `recorded`, `existing` with the
  first binding, `different_target` with the first binding, or `erased` when the
  source ID has a tombstone. It has no update and no delete. Phase 30 turns
  `different_target` into `binding_target_conflict`, unless both records now
  have the same survivor.
- **Binding lookup** (`bindingLookup`, D9). `bySource` returns the binding of each
  role. `byTarget` returns the bindings of the records it is given, for one
  organization only.
- **Survivor read** (`survivors`, O6). `survivorOf` returns the last survivor of a
  chain of merges, or the record itself. It gives an unknown record back
  unchanged, so that it says nothing about whether the record exists.
  `mergedInto` returns every record merged into a survivor.
- **Tombstones** (`tombstones.isErased`, O72). One tombstone covers the whole
  source record, whatever its roles. Erasing a survivor also tombstones the
  source IDs of the records merged into it.
- **Money identity** (`moneyIdentity.find`, O16). The organization, source system,
  installation, record family and source object ID.
- **Record visibility** (`visibility.canSee`, Phase 10). It answers `false` for a
  record that does not exist.

The real adapters must pass `describeOwnerContract` in
`tests/unit/acceptance/issue-2554/owner-contract.ts`, which the doubles pass
today.

## How a People import uses a source ID

The Columns step asks which system the IDs come from when a used column holds
source IDs. A name becomes a `live` namespace with the installation `main`. A name
that differs from a known system only in the separators beside a letter, such as
"Site Stacker" and "SiteStacker", means the known system. A separator between two
digits counts: "Access 1.1" and "Access 11" are two systems. The import keeps the
namespace, and another namespace makes an earlier plan out of date.

The check looks a source ID up first. One person is a match. An erased source ID
leaves the row out, and the page does not say why. Several people need a decision,
and "Add as a new person" is not offered, because a bound ID can't get a second
person. When the bound record no longer exists, the row needs fixing. An ID that no
binding can take needs fixing in the file. A lookup that is refused stops the check.
When an import reversal archived the one person whom the ID names, the row waits for a
decision. See [Restoring a person](#restoring-a-person).

Only a row without a binding is matched by its values. If the person who matches is
already bound to another ID of the same system (`findBoundPeople`), the row needs a
decision, because two IDs in one system speak for two people.

For a row that needs a decision the check stores every record it fitted, as IDs. A
decision is carried to a later check only while this list is the same.

After Confirm, the import asks no owner for a match and binds nothing itself. It gives
the owner of People each person together with the prepared binding of the row's source
ID, in the role `person_1` (`prepareSourceBinding`). For a person who is already in Asym
the binding travels with the first write of the row. A row that writes nothing is not
sent, so its ID stays unbound. For each part of the import it asks once whether one of
the people is staff, deceased or hidden from the acting person by now: the person whom a
row writes to, and every person a decided row fitted. Nothing is written for such a row.

### Ports of the owner of possible duplicates

The types are in `import-owners.ts`. `LIVE_IMPORT_OWNERS` is `undefined`.

- **Find people** (`findPeople`, O47). The owner answers for the values of each
  row: nobody, one person, several people, or a Shared mailbox. An address leads to the
  person who has it and to everybody who shares it. It names every record
  it found and says of each whether its first name agrees or differs. Core compares no
  names and splits none. For a Shared mailbox there may be no record. Core holds the
  row when one of them is staff, deceased or not visible to the acting person.
  Otherwise it shows a record whose first name agrees before one whose first name
  differs, and says how many people fit when the viewer may see all of them.
- **Record revisions** (`revisionsOf`). The revision of each record, or `null` for
  a record that no longer exists.
- **File possible duplicates** (`fileDuplicates`, O95). It gets each person the
  import added after an uncertain match, with the import's ID. It answers with the
  possible duplicate, with likely spouses when both share a household, or with
  nothing to file. The same identity must give the same answer. It never merges.
- **Duplicate links** (`duplicateLinks`). The page of a filed duplicate inside this
  app, or `hidden` for a person who may not see it.

Filing starts when row writes close, even after a stop, a switch-off or a worker
failure. The people stay added. Each retry uses the same row identities and files
only the rows that still need an answer. The next import waits while a filing
request is open. If the acting person loses permission or recovery gives up, the
next import can start. The results page then marks the list as unfinished and
shows which added rows still lack an answer.

### Adding a person

`addPerson` belongs to the owner of People (Phase 9). It writes the person and the
binding in **one transaction**, the binding through the binding command above. If one
of them fails, neither stays. Its other rules:

- **One identity, one person.** The same `identity` adds at most one person, for ever.
  A retry gets the same person back. If that person was erased since, the answer is
  `changed_since_check` and nobody is added.
- **A source ID that is taken.** If the source ID is bound to somebody or erased,
  nobody is added. The answer is `changed_since_check` for both.
- **Somebody who matches now.** Under its own lock the owner asks its matching rule for
  the values again. If a person has the same email and an agreeing first name, alone
  or among several, nobody is added and the answer is `changed_since_check`. A person
  with another first name is no match. Two kinds of people don't count:
  - the people in `separateFrom`. A member decided to add the row beside exactly these.
    Anybody else still counts.
  - a person whom the same import (`origin.importId`) added from a row with another
    source ID. Real duplicates in one file come in as separate people. If one of the two
    rows has no source ID, the person counts.
- **An email that somebody in `separateFrom` has.** One email has one holder, and that
  stays so. The person is added without it, the owner remembers that they share it, and
  the answer holds `leftOut: ["email"]`. If nobody has the email any more, the person is
  added with it. The list must be the one of the confirmed row and cover everybody who
  has or shares the email. The import stores the left-out field with the outcome, and
  Results names it.
- **An email that somebody else has.** Nobody is added and the answer is `email_taken`.
  This also holds between two rows of one file, so a second person with the same email
  does not come in. Where the order of the rows can't tell who comes in, the button of
  Review gives no number.
- **Two people of one file.** Only the owner knows at that moment that such a pair exists,
  so filing it as a possible duplicate is the owner's work. Core files only rows that
  needed a decision.
- **One new person with more than one row.** Rows with the same source ID stand for one
  person, and so do rows with the same email and an agreeing first name when one of them
  has no source ID. The first of these rows that can add the person does so, and the others
  end as `same_person_in_file`. `restrictions` of that one request holds what all of these
  rows ask for, so nobody comes in without a wish that only a later row names. For these
  wishes Core follows the rows all the way: when row 2 belongs to row 1 and row 3 to row 2,
  the wishes of all three hold for whoever comes in. The order of the rows makes no
  difference. The rows of somebody who is in Asym already count too, also when they change
  nothing there. If another row adds a second person beside them, for example when the
  source ID can't be saved, that person comes in with the wishes of both. The person in Asym
  gets only what their own rows ask for. A row that is left out asks for nothing, but it
  still says which of the other rows belong together. When one of these restrictions can't be
  saved, none of the rows adds the person, and the results say so for each of them.
- **A person who lost the right.** The answer is `authority_lost`, and nothing is
  written.

`changed_since_check` and `email_taken` are the only answers that may come from a person
who is already in Asym or was erased. The owner must not use `owner_refused` or
`value_not_accepted` for such a person. An answer Core does not know is stored as `changed_since_check`.

The real owner must pass `describePersonContract` in
`tests/unit/acceptance/issue-2569/person-contract.ts`, which the double passes today, for
adding, filling in and restricting. It must run the cases in which two imports ask at the
same time on two separate database connections. The rules for details, main details and
households are proven only for the double, in `tests/unit/acceptance/issue-2568`.

### Filling in and restricting a person

These ports belong to the owner of People too. They only add. The import asks in this
order: each restriction, the fields, the opt-in evidence, the household.

**The binding.** `fillInPerson` and `restrictPerson` take the row's `binding` and save it
in the same transaction as what they write. If one of them fails, neither stays.
`fillInPerson` may come without an addition, only to bind.

- **An ID that is already bound to this person passes**, in whatever role, and nothing is
  bound again. People may rightly have two IDs, by a member's choice or by a merge.
- **A binding counts for the survivor.** If its target and the person now have the same
  last survivor, the ID is theirs, as for `different_target` above.
- **An ID that belongs to somebody else, or is erased,** is refused as
  `changed_since_check`, and nothing of the call is saved. It belongs to somebody else
  when it has a target in any role and no target is this person.
- **No second ID without a decision.** Here "the person" is the last survivor of the
  record that the call names. If the binding would be new and the person, or a record that
  was merged into them, already has another ID of the same namespace and
  record family, the answer is `changed_since_check` and nothing is saved. An ID that the
  same import bound counts too. `chosen` lifts this rule and no other. It is true only when a member
  chose this person in Review, and not when the row waited only for its address.
- **Two IDs at the same time.** The owner looks and binds under one lock on the person, so
  that of two calls with different IDs only one is saved.

**The writes.**

- `addPerson` saves the person and their `restrictions` in one transaction. If a
  restriction can't be saved, the answer is `restriction_not_saved` and nobody is added.
- The answer of `addPerson` names the person, each restriction and each list membership,
  every one as an effect of its own. The import does not believe an answer in which a
  restriction or a list of the row has none. A list that two columns name is one membership.
  An import reversal ends such a membership also when the person stays. Their other values
  go or stay with the person.
- `restrictPerson` and `keepOptInEvidence` answer `added` only for what they saved, with
  its effect. A restriction that was in place before, or evidence of the same opt-in, is
  `already_there`, without an effect. Both answers let the row go on.
- Every change of `fillInPerson` has its own effect. Only tags share one, because they
  change as a set. The import does not believe an answer, or a receipt found later, in
  which a change has none.
- `fillInPerson` gives one answer for each field. An empty field that has a value by now,
  or that staff changed since the revision, is `kept`. A detail that is there already is
  `already_there`. A main detail or a current address that staff changed since stays, and
  the new one is added beside it: `added_not_main` or `added_not_current`.
- `addToHousehold` answers `kept` for a person whom staff moved to another household since
  the revision. It may come for one person only. The household is made once there are two.
- What this import wrote is never newer work by staff, for the same row or another one.
- A record that was merged away or archived gets nothing, no value and no binding. For a
  merged record the owner either writes and binds everything on the last survivor, or
  answers `changed_since_check` and saves nothing. This holds without a source ID too.
  One thing is saved for an archived person: a restriction by `restrictPerson`.
- Somebody who became a member of staff, was marked deceased or is no longer visible to the
  acting person gets nothing, no value and no binding, and the answer is
  `changed_since_check`. The import asks who is protected once for each part, so only the
  owner, under its own lock, sees a change between that question and the write. This does
  not count for a person whom the same import added.
- The same `identity` writes nothing again and gives the same answer as the first time.
- An erased person gets nothing. The answer is `changed_since_check`.
- All four ports check the right inside the write. When the acting person has lost it, the
  answer is `authority_lost` and nothing is saved.

**What the import does with a refusal.** A refused restriction or a refused `fillInPerson`
ends the row. So does `changed_since_check` for one field or for the evidence, because it
can mean an erased person. `kept` never does.

**What `validate` answers before that.** It lists a field only when the write would change
something. A tag, a list, evidence of the same opt-in, or a household that the person has
already is left out. An address is there already only when all its parts agree. Otherwise
the same file reads "Will be filled in" each time.

For a matched person, only the owner can confirm which restrictions are already in
place. It returns those field keys in `existingRestrictions`. A yes for any other
restriction still has to be saved, even when the owner omits it from `changes` or
marks it kept. A no never removes a restriction. New people still receive all their
restrictions in the same command that adds them.

For a new person `validate` gets `separateFrom`, the people the search named for the row,
also before anybody decided. When one of them has the email, the answer is `accepted`
with `leftOut: ["email"]`. The search's list and its marker go along as `emailMatch`.
When they changed since, the answer is `crm_people_moved` and the check starts the part
again. Review says that the email stays with the other person before anybody chooses.

A file without source IDs and without emails has nothing to match. Imported twice, it
adds its people twice.

### Restoring a person

An import reversal archives the people whom its import added. When the same file comes
again, each source ID still names its person. The check asks one question for all of them:
restore them, or leave their rows out. Nobody is restored without that decision, and "Add
as a new person" is not offered. Each new check asks again. Both ports belong to the owner
of People, and the real owner must pass their part of `describePersonContract`.

- **Who can be restored** (`restorableAmong`). The check asks about every person whom a
  source ID names. The owner answers with the person's revision only if an import
  reversal archived them, they still exist and the acting person may restore them. For
  everybody else the answer is `null`, also for a person whom somebody archived by hand.
  Where the ID names nobody else, this answer counts, whatever `revisionsOf` says about an
  archived person. The revision is the one that `validate` and `restorePerson` compare.
- **What the row would fill in** (`validate`). For such a person the question carries
  `restores: true`. The owner then answers as if the person were in Asym already. Without
  the mark an archived person gets nothing.
- **Restoring** (`restorePerson`). It comes after the row's restrictions and before every
  value, so nobody is back in Asym without a wish not to be contacted. The answer is
  `added` with one effect, `person_unarchived`. It is `already_there` when somebody else
  restored the person by now. It is `changed_since_check` when the person has another
  revision, was erased or became protected. Then the rest of the row is not written.
- The rules above for `identity`, the right of the acting person and the organization hold
  for both ports.

A wish not to be contacted counts wherever it stands in the file. When several rows belong
to one archived person, the import saves the restrictions of all of these rows before the
first of them restores the person. Every row of the person that the import may write
counts, also one that staff matched by hand and one that the person who pressed Confirm
can't open. So does every other row that stands for the same person in the file, such as
one with the same email and no source ID, whether it would add somebody or the check found
somebody else for it. Only a row that staff matched to somebody else by hand doesn't count.
A row that needs fixing, is held or is left out asks for nothing. When one of these
restrictions can't be saved, the person stays archived. None of their rows is written, and
the results say so for each of them.

A held row restores nobody. While its person is archived, the reviewer sees no value to
fill in. A reversal of the later import archives a restored person again if nothing else
has changed.

## Source IDs the first importer saved

The first importer (#2686) keeps its source IDs in `private.import_bindings`.
**The first real lookup adapter must answer for those IDs, or move them into the
carrier, before any Phase 30 write is switched on.** Otherwise a record that one
importer brought in is brought in again by the other.

That table does not hold everything a binding needs. The adapter's owner decides:

- **Environment, installation and mode.** The table has one flat `source`. Nobody
  recorded the other three, so each `source` value needs a namespace chosen for it.
- **Source system.** `source` allows capitals and hyphens. A source system does not.
- **Record family and role.** The table has `kind`: worker, fund, donor or gift.
  A fund and a gift have no role among the five that decision 17 names, and no
  target kind here.
- **Reversed imports.** A row with `archived_at` points to a record that an import
  reversal archived. That is not an erasure.
