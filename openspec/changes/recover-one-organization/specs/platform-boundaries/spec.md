# Delta for Platform System Boundaries

## ADDED Requirements

### Requirement: One Organization Is Repaired Without Rolling Back The Others

The platform SHALL be able to bring back lost records of one organization from a restored copy of the database while the live database stays in use. A repair MUST NOT add, change, remove or hold back any record of another organization, and MUST NOT need the platform to switch to the copy.

#### Scenario: Records of one organization were deleted

- **GIVEN** a backup, and work by several organizations after it
- **WHEN** ministry updates that one organization lost are put back from a copy of that backup
- **THEN** the organization has them again, with their comments and reactions
- **AND** every record of the other organizations is as it was, including what they did after the backup

#### Scenario: The repair is run again or breaks off

- **WHEN** the same repair runs a second time, or two run at once
- **THEN** each record is there once
- **AND** a repair that breaks off leaves each update whole or away, and can be run again

### Requirement: A Repair Adds Only What Is Missing

A repair MUST only add records that the live database no longer has. It MUST NOT write to a record that exists, and it SHALL report how many records differ, so that nobody takes the repair for complete. It MUST NOT bring back access, invitations, consent, suppressions, waiting messages or requests to a payment provider.

#### Scenario: A record changed after the backup

- **GIVEN** a donor's record that was corrected after the backup
- **WHEN** the organization is compared and repaired
- **THEN** the record keeps the correction
- **AND** the comparison counts it as changed

#### Scenario: The organization is closed

- **GIVEN** an organization that closed after the backup
- **WHEN** somebody tries to repair it
- **THEN** the repair is refused and the organization stays closed

### Requirement: A Person Decides What Comes Back

A repair SHALL put back only records that a person has named after seeing when each was deleted and by whom, where the audit log says so. What others can see MUST wait for the organization's own review before it is shown again. A comment that staff deleted MUST NOT come back, and an update that staff rejected or withdrew MUST stay so.

#### Scenario: One update was deleted on purpose

- **GIVEN** three missing updates, one of which the organization deleted on purpose
- **WHEN** that one is taken out of the plan and the repair runs
- **THEN** the other two come back and that one does not
- **AND** an update that had been approved waits for staff to approve it again

### Requirement: A Recovery Rehearsal Proves The Organization's Files

A rehearsal SHALL read every stored file that one organization's records in the restored copy need, its media and issued receipts among them, and compare each with its recorded size and digest. It MUST fail when one is missing or differs. It MUST NOT change anything, read or name another organization's files, or report a name that a person chose.

#### Scenario: A receipt file is missing or changed

- **GIVEN** a restored copy of the database and an offline copy of the stored files
- **WHEN** the rehearsal finds one issued receipt missing, cut off or with other bytes
- **THEN** it fails, and names the file by its key and the reason
- **AND** the rehearsal of another organization, whose files are whole, passes

### Requirement: A Donor's Stop Is Always Accepted During A Recovery

A donor's request to stop a monthly gift MUST be accepted at any time while an organization is compared, repaired or recovered, and MUST hold afterwards.

#### Scenario: A donor stops a gift while a repair runs

- **GIVEN** a repair that has not finished
- **WHEN** a donor of that organization stops a monthly gift
- **THEN** the stop is accepted at once
- **AND** it holds when the repair is done

### Requirement: Changed Records Are Replaced Only In A Recorded Recovery

Before a recovery replaces records that still exist, it MUST be recorded with who started it, when and why, and the organization MUST have a status that holds its other writers back until it ends. That status MUST NOT hold back a donor's stop or lose what a provider sends. The recovery MUST apply the stops, unsubscribes and closings made since the backup before it ends.

#### Scenario: Staff work during such a recovery

- **GIVEN** an open recovery of one organization
- **WHEN** its staff change a record
- **THEN** the change is refused, with the reason
- **AND** the other organizations' staff notice nothing
