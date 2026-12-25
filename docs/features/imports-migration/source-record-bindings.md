# Source record bindings

A Source Record Binding links one source record to the Asym record it became
(decision 17 of the [Phase 30 specification](../../prds/sitestacker-parity/phase-30-imports-migration.md)).
Issue #2554 built the source namespaces and the ports. **No real binding is
written yet.** The carrier is `public.crm_record_links` or its owner's
generalized successor (D9), and its owner has not generalized it.

The code is in `packages/api/src/admin/imports-migration`:

| File                      | What it holds                                                                  |
| ------------------------- | ------------------------------------------------------------------------------ |
| `source-namespaces.ts`    | Registers a source namespace and reads one, for a person with `imports.commit` |
| `source-binding-ports.ts` | The types of the ports below                                                   |
| `source-bindings.ts`      | Writes a binding, looks a source ID up, and reads where a record came from     |
| `import-sources.ts`       | Looks up and binds the source IDs of one People import                         |
| `import-matcher.ts`       | Decides which person a row of a People import matches                          |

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
source IDs. A name becomes a `live` namespace with the installation `main`. The
import keeps the namespace, and another namespace makes an earlier plan out of
date.

The check looks a source ID up first. One person is a match. An erased source ID
leaves the row out, and the page does not say why. Several people need a decision.
A lookup that is refused stops the check. Only a row without a binding is matched
by its values.

At Confirm, each person the import adds is bound to the source ID of the row, in
the role `person_1`. The person is found again by the identity of the row, so a
retry adds nobody twice. A row whose source ID was erased, or bound to somebody
else after the check, is not added.

### Ports of the owner of possible duplicates

The types are in `import-owners.ts`. `LIVE_IMPORT_OWNERS` is `undefined`.

- **Find people** (`findPeople`, O47). The owner answers for the values of each
  row: nobody, one person with or without the same first name, several people, or
  a Shared mailbox. Core compares no names and splits none. For several people the
  owner must name one record. If a person who is staff, deceased or not visible to
  the acting person is among them, it must name that one, because the hold rule
  reads only the named record. For a Shared mailbox it names a record when it
  knows one, by the same rule.
- **Record revisions** (`revisionsOf`). The revision of each record, or `null` for
  a record that no longer exists.
- **Added person** (`personAdded`). The person an identity added before, if any.
- **File possible duplicates** (`fileDuplicates`, O95). It gets each person the
  import added after an uncertain match, with the import's ID. It answers with the
  possible duplicate, with likely spouses when both share a household, or with
  nothing to file. The same identity must give the same answer. It never merges.
- **Duplicate links** (`duplicateLinks`). The page of a filed duplicate inside this
  app, or `hidden` for a person who may not see it.

Filing runs in the last part of the import, after the people are saved. If it
fails, the people stay added and the job tries again.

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
