## ADDED Requirements

### Requirement: Private files have no address of their own

The system MUST serve a private file only through Core, and MUST check the reader's current right to that file on every request.

#### Scenario: A person keeps an old address

- **GIVEN** a staff member who has downloaded a file
- **WHEN** their right ends and they open the same address again
- **THEN** Core refuses and sends no part of the file

#### Scenario: Someone asks Storage directly

- **WHEN** a visitor, a reader or the person who added a file asks Storage for it, for a link to it or for a list
- **THEN** Storage gives none of them

#### Scenario: Server code passes something else than the request's own session

- **WHEN** code asks for a file with a client that Core did not make for the request, or the answer names another bucket or another file
- **THEN** Core refuses before it uses its Storage key

#### Scenario: Storage does not work

- **WHEN** Storage refuses Core, is busy or stops in the middle
- **THEN** Core says that it is unavailable and reports the failure
- **AND** it does not tell the person that they lack permission or must upload again

### Requirement: Each kind of file has its own rule

The system MUST hold for each kind who may add, read and remove its files, its size limit and its types, in one place in code and in a matching database rule.

#### Scenario: A kind has no rule

- **WHEN** a kind is missing from the code or from the database, or the two differ
- **THEN** a test fails, and the database keeps no file of a kind it does not know

#### Scenario: A right to one kind

- **GIVEN** a person with a right to one kind only
- **WHEN** they use it on a file of another kind
- **THEN** the database refuses

#### Scenario: Another organization

- **WHEN** a person asks for a file of another organization
- **THEN** the answer is the same as for a file that does not exist

### Requirement: Core checks the real content

The system MUST read an uploaded file back before anyone can use it, and MUST refuse one whose size or content differs from what was declared.

#### Scenario: A page is named as a PDF

- **WHEN** a person uploads HTML declared as a PDF
- **THEN** Core refuses the file and its bytes are deleted

#### Scenario: A file is downloaded

- **WHEN** a permitted reader downloads a file
- **THEN** the browser saves it and does not open it as a page of Core

### Requirement: A file is written once and removed completely

The system MUST never replace a file. It MUST refuse to remove a file in use, and removing a file MUST delete its bytes.

#### Scenario: The upload link is used again

- **WHEN** someone uses an upload link a second time
- **THEN** a stored file does not change
- **AND** bytes sent after a removal belong to no file, nobody can open them, and the worker deletes them

#### Scenario: The last answer of an upload is lost

- **GIVEN** a person whose document was added but whose browser got no answer
- **WHEN** they send the same title for the same file again
- **THEN** Core says yes, and there is still one document
- **AND** with another title Core says that the document is already in the list, and adds no second one

#### Scenario: An upload is not finished

- **WHEN** an upload is abandoned and its link has ended
- **THEN** the worker deletes its record and its bytes
- **AND** a file in use stays

#### Scenario: An organization is stopped

- **WHEN** worker commands for an organization are refused, for example during a restore
- **THEN** cleanup changes nothing there and goes on for the others
