## ADDED Requirements

### Requirement: One Shared Vocabulary Describes And Never Decides

Core SHALL keep one shared vocabulary that screens, the server and agent tools can use without loading server code. It is meant for concepts, relationships, roles, policies and actions. It MUST be static: it SHALL store no record, perform no runtime input or output, and depend on no other workspace package. Permissions, thresholds, consent, tenant settings and grants SHALL stay with their owners, and an entry MUST NOT grant, withhold or change any of them. Tenants SHALL NOT edit the vocabulary.

#### Scenario: A surface needs the name of a concept

- **WHEN** a screen, a server module or an agent tool names a concept that the vocabulary holds
- **THEN** it can import the entry without loading server code, a database client or provider code

#### Scenario: Someone adds input, output or a dependency to the vocabulary

- **WHEN** a change makes the vocabulary import another workspace package, or read or send anything at runtime
- **THEN** a required check fails

#### Scenario: An entry describes something that is subject to a permission

- **WHEN** an entry names a concept that only some people may see or change
- **THEN** access is still decided by the permission's owner
- **AND** the presence of the entry gives nobody access

### Requirement: Vocabulary Entries Are Sound

Every entry an entry points to MUST exist. No two entries of a kind SHALL share an id or a label. Every entry MUST be used by something outside the vocabulary. The feature that ships a concept adds its entry in the same change.

#### Scenario: An entry points to something missing

- **WHEN** an entry names another entry that does not exist
- **THEN** a required check fails and names both

#### Scenario: Two entries share a name

- **WHEN** two entries of one kind have the same id or label, whatever their capitals
- **THEN** a required check fails and names the shared name

#### Scenario: An entry is used nowhere

- **WHEN** nothing outside the vocabulary uses an entry
- **THEN** a required check fails and names the entry

### Requirement: Only The CRM List Is Bound To The Link Enum

The CRM's identity concepts and the database enum `public.crm_link_entity_type` SHALL be the same ordered list and SHALL change together, only by appending. A concept outside that list MUST NOT need a value in that enum, and MUST be registered beside the list and not in it.

#### Scenario: The CRM list and the enum differ

- **WHEN** one side gains, loses, renames or reorders a value without the other
- **THEN** a required check fails

#### Scenario: A concept outside the CRM is registered

- **WHEN** a feature registers a concept that no CRM record link points to
- **THEN** it joins a list of its own in the vocabulary
- **AND** the CRM's list and the database enum stay as they are

#### Scenario: Existing CRM code uses the concepts

- **WHEN** server code reads the CRM's concepts through the CRM module
- **THEN** it gets the same entries and types that the vocabulary holds
