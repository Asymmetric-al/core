# Delta for Platform Surfaces

## ADDED Requirements

### Requirement: A People Import Says What Is Wrong, What It Will Do And What It Did

The People import MUST tell an administrator, for each rejected row, which field is wrong and why, in words, with the value from the file only for a date and an amount, and only in the form of one. It MUST refuse a new gift dated after today in the legal entity's tax time zone, name each legal entity it totals, and count what a reversal archived, kept and left in place. A reversal or a stop MUST NOT start before the administrator confirms its stated result with a reason.

#### Scenario: A row is rejected

- **WHEN** an administrator opens an import whose file has rejected rows
- **THEN** each row shows its number, one sentence that names the field and the reason, and the code
- **AND** no name, email address, alias or worker's identifier from the file is stored with the explanation or shown

#### Scenario: A rejected field holds text that is not a date or an amount

- **WHEN** a row is rejected for a field other than a gift's date or an amount, or for a date or an amount in another form
- **THEN** the field and the reason are stored and shown, and the text from the file is not
- **AND** the page says which row of the file to look at

#### Scenario: A row has a field Core does not know

- **WHEN** a row or one of a gift's lines has a field Core does not know
- **THEN** the page says so and names the row, and the line if there is one, but not the field

#### Scenario: A gift is dated after today

- **WHEN** a file holds a gift dated after today where its legal entity is based
- **THEN** the file check rejects that row and nothing of the file can be imported
- **AND** while the legal entity has no tax time zone, only a date that has not begun anywhere is refused
- **AND** a gift that Core already holds from the same row stays unchanged, whatever its date

#### Scenario: An administrator prepares a reversal

- **WHEN** an administrator presses the button that prepares a reversal or stops an import
- **THEN** a dialog says what will be archived and what stays, and nothing has changed yet
- **AND** the change is sent once, after a reason is given and the button that names the result is pressed

#### Scenario: A reversal has finished

- **WHEN** an administrator opens a reversed or stopped import
- **THEN** the page counts the people archived, the people kept, and the gifts and funds that stay
- **AND** records that an earlier import brought in are not counted

## REMOVED Requirements

### Requirement: GraphQL Is A Shared-Record Surface Adapter

**Reason**: The CRM, CMS and database plan retires the donor GraphQL endpoint in
WP4b. No caller of it was found in application code, it is a parallel surface
that carries its own requirements, and it held the role-mutation escalation that
WP0 closes (audit A01, B02). The retirement rests on the plan section 15.1
default "retire", taken under the implementation record (D-07); it is a default
taken, not a fresh owner ruling. If the owner keeps the endpoint, this removal is
withdrawn and its mutations go through the same commands as every other adapter.
**Migration**: Ministry Update reactions keep their HTTP adapters, which call
`react_to_ministry_update` directly; no shared reaction command module
remains. Gift begin keeps no GraphQL adapter, and `donation-lifecycle` (as
amended by this change) holds its HTTP path. WP4b removes the endpoint, its
handler and its approved exception in the data-access boundary guide in the
same change, with the comment and reaction command modules that only the
handler called. No comment command runs after that: HTTP comments POST
refuses until comments are saved (AL-2911), and `atomic_add_post_comment` stays
in the database until a contract migration drops it (ADR-0120).
