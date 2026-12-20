# Spec Delta

## Purpose

Defines how Core reports third-party UI audit results and how it enforces
accessibility, so real defects block regressions without score bookkeeping.

## ADDED Requirements

### Requirement: First-Party UI Lint Enforces Accessibility Rules

The root lint policy SHALL preserve JSX accessibility coverage across first-party
apps, workspace packages and tests, including new JSX and TSX renderers. It SHALL cover alternative text, anchor content and validity, label
association, keyboard access for interactive handlers, semantic roles, valid
ARIA and focus order. A violation SHALL fail local lint and the required CI
lint check.

#### Scenario: A shared package renderer emits inaccessible markup

- **WHEN** first-party code in a workspace package that renders production JSX, such as the public CMS page renderer, adds an accessibility violation
- **THEN** lint fails and names the file, line and rule

#### Scenario: A new workspace package starts rendering JSX

- **WHEN** a first-party workspace package gains production JSX sources but its lint configuration does not apply the accessibility rules
- **THEN** the repository's verification fails and names the package

#### Scenario: A non-interactive element gains a click handler

- **WHEN** first-party code adds a click handler to a non-interactive element without keyboard support or a semantic role
- **THEN** lint fails and names the file, line and rule
- **AND** the required CI lint check fails for the same violation

#### Scenario: An image is added without alternative text

- **WHEN** first-party code renders an image element without alternative text
- **THEN** lint fails and names the file, line and rule

### Requirement: Shared Components Are Linted With Native Semantics

When first-party code uses a shared UI component that renders a native element,
accessibility lint SHALL apply that element's rules. A shared wrapper SHALL NOT
hide a violation the native element would report. Every shared export that
renders a native element by default SHALL be mapped. First-party code SHALL use
mapped shared components under their exported names, so an import alias, a
namespace import or a local rebinding cannot bypass the mapping.

#### Scenario: A shared component wraps a native element

- **WHEN** first-party code uses a shared component that renders a native button, link, image, input or label
- **THEN** accessibility lint evaluates that usage as the native element
- **AND** a violation the native element would report is reported for the shared component usage

#### Scenario: A mapped shared component is used under another name

- **WHEN** first-party code imports a mapped shared component under a different local name or imports its module as a namespace, through any import path that resolves to it, including the shared package's internal alias, or binds it to another local name such as `const SharedButton = Button;`
- **THEN** lint fails and names the file, line and the component's exported name or module

#### Scenario: A shared export renders a native element but is not mapped

- **WHEN** a shared UI export renders a native control, image or link by default, such as a link-styled button that renders an anchor, and the accessibility mapping omits it
- **THEN** the repository's verification fails and names the export and its native element

#### Scenario: A new shared export is added

- **WHEN** a change adds an export to the shared UI package without classifying the native element it renders by default
- **THEN** the repository's verification fails and names the unclassified export

### Requirement: Accessibility Coverage Does Not Add Debt Allowances

New accessibility checks SHALL be adopted without residual-debt exceptions,
a baseline, additional inline suppressions or wider path or role exclusions.
Real violations SHALL be repaired at the owning component. Static false
positives SHALL require corrected classification and regression fixtures.

#### Scenario: A wrapper mapping creates a false positive

- **WHEN** a shared component name also identifies an unrelated SVG icon or chart annotation
- **THEN** verification distinguishes their semantics and still rejects the corresponding violation on the shared native control

#### Scenario: A newly detected violation remains

- **WHEN** a proposed mapping exposes a real violation
- **THEN** the change must resolve it before adoption
- **AND** adding a suppression entry, issue citation or new exception does not satisfy the requirement

### Requirement: Rendered Tests Verify Adjustable Separators

An adjustable column separator SHALL expose its accessible name, vertical
orientation, current rendered width and effective minimum and maximum.
Verification SHALL check the live control in addition to static lint.

#### Scenario: The column width changes

- **WHEN** a user drags the handle, presses a horizontal arrow or uses Shift for a larger step
- **THEN** the current value tracks the displayed width within the advertised bounds
- **AND** the check fails if the current value is absent, stale or outside those bounds

#### Scenario: Resizing is disabled

- **WHEN** a column cannot be adjusted
- **THEN** its separator stays outside the tab sequence, exposes no adjustable range and leaves the column width unchanged
