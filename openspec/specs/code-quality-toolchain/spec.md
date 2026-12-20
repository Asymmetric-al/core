# code-quality-toolchain Specification

## Purpose

Defines how Core lints, formats and type-checks its own source, and how lint
findings may be repaired, so that code written by people and by agents meets
one enforced standard.

## Requirements

### Requirement: One Root Quality Policy

Core SHALL lint its JavaScript and TypeScript source with one policy defined in
one configuration file at the repository root, used by every lint command, hook
and editor integration. A lint run SHALL fail on a warning as it fails on an
error. Every rule the policy turns off or reconfigures, every path it ignores
and every scoped override SHALL carry its reason in that file as data the
policy's own test reads, never as a source comment.

#### Scenario: A command is given another configuration

- **WHEN** a lint command is asked to load a policy file from a workspace or any other nested location
- **THEN** the command refuses to run

#### Scenario: A rule is turned off without a reason

- **WHEN** a change turns a rule off, adds an ignored path or adds a scoped override without stating why
- **THEN** the policy's reason test fails, or review rejects the change where the test cannot see it

#### Scenario: A lint run reports only warnings

- **WHEN** a lint run finds warnings and no errors
- **THEN** the run fails

### Requirement: A Crash Is Never A Pass

A lint run SHALL distinguish findings from failures of the tool itself. A
crashing rule plugin, a configuration that cannot load, or a typed-lint backend
that cannot start SHALL end the run with a failure status different from the
one for findings, with the original message. A lint run SHALL refuse to start
when a suppression file for the linter exists.

#### Scenario: A rule plugin crashes on a file

- **WHEN** a rule plugin throws while linting a file
- **THEN** the run fails as a tool failure, not as findings and not as a pass

#### Scenario: A suppression file appears

- **WHEN** a linter suppression file exists in the lint working directory
- **THEN** the lint run refuses to start and names the file

### Requirement: The Typed-Lint Backend Is Proved

Type-aware lint SHALL run on the pinned backend, selected by the lint launcher
and not by the environment it inherits. The repository SHALL hold a check that
shows the pinned backend is the program that executes, and that no competing
backend is installed.

#### Scenario: The pinned backend runs

- **WHEN** the backend check runs on a supported platform
- **THEN** a typed-only finding is reported and the recorded invocation is the pinned backend's

#### Scenario: The backend cannot start

- **WHEN** the backend selector points at a program that does not exist
- **THEN** the typed lint run fails as a tool failure

#### Scenario: A competing backend is installed

- **WHEN** another typed-lint backend package is present in the installation
- **THEN** the toolchain verification fails

### Requirement: Compiler Roles Stay Separate

Core SHALL pin one native TypeScript release for its workspaces, used by the
framework builds, the editors and the type tests, and SHALL keep the pinned
classic TypeScript package for tools that need the compiler API, the parser or
the editor service. Every authored TypeScript scope SHALL be recorded as a
compiled program, a lint-context-only program with its reason, generated
output, or an intentional negative fixture.

#### Scenario: A workspace pin drifts

- **WHEN** a workspace declares a compiler version other than the pinned one
- **THEN** the toolchain verification fails and names the workspace

#### Scenario: A tool needs the compiler API

- **WHEN** a script imports the TypeScript API
- **THEN** it resolves the classic package, not the native compiler

#### Scenario: An authored route contradicts its generated types

- **WHEN** a route's exports are incompatible with the framework's generated route types
- **THEN** the public typecheck command fails

### Requirement: Type Checks Run On A Matching Port

The type-check gates SHALL run TSRS through one launcher that the inherited
environment cannot redirect, and the toolchain verification SHALL fail when the
pinned TSRS does not port exactly the pinned native TypeScript release.

#### Scenario: The type checker ports another release

- **WHEN** the pinned TSRS declares that it ports a TypeScript release other than the native compiler's pin
- **THEN** the toolchain verification fails

#### Scenario: The environment names another type checker

- **WHEN** the type-check launcher inherits a variable that would select another TSRS binary or mode
- **THEN** the launcher drops it and checks in reference mode

#### Scenario: A type error reaches a gate

- **WHEN** a program checked through the launcher has a type error
- **THEN** the launcher reports the diagnostic and exits non-zero

### Requirement: Formatting Never Rewrites Protected Content

Core SHALL format with one configuration at the repository root. Hashed
records, evidence, archived specifications, verbatim imported assets and other
protected content SHALL be excluded from formatting. JavaScript and TypeScript formatter consumers SHALL use the shared adapter. The two Python
renderers SHALL call the installed Oxfmt CLI from the root with the same flags. All consumers SHALL treat
imported content as data and SHALL fail without writing when the formatter is unavailable.

#### Scenario: The formatter runs over the repository

- **WHEN** the formatter runs from the repository root
- **THEN** no protected file is reported or changed

#### Scenario: A generator runs without the formatter

- **WHEN** a script that formats its output cannot load the formatter
- **THEN** it fails and leaves the previously published output unchanged

#### Scenario: Imported content carries its own formatter configuration

- **WHEN** imported content includes formatter configuration or plugins
- **THEN** formatting that content does not load or run them

### Requirement: No Baseline Remains

The root lint policy SHALL apply every rule to its declared scope. A change
SHALL NOT reintroduce a pending list, a suppression file or a count allowance
for migration findings. Permanent exceptions SHALL remain narrow and state
their semantic reason. The existing shadcn ledger belongs to the UI bridge,
and the per-file comment counts that `core/no-comments` reads belong to the
`ban-source-comments` ratchet.

#### Scenario: A rule was formerly deferred in a workspace

- **WHEN** the rule's seeded violation runs in that workspace through the root policy
- **THEN** the rule reports the violation and its corrected example passes

### Requirement: Unenforced Paths Do Not Grow

The paths on which a policy rule is not enforced SHALL NOT grow. A rule
found off without a stated exception SHALL be turned on and its findings
repaired. A change SHALL NOT restore a retired one-time exception.

#### Scenario: A change silently disables a rule

- **WHEN** a policy change leaves a previously checked path outside a rule's scope
- **THEN** the corresponding seeded case fails or review rejects the change

### Requirement: Typed Lint Reports Unused Directives

A disable directive SHALL name a rule, an issue and the invariant it protects.
The typed run SHALL fail on unused Oxlint directives. The untyped edit check
SHALL leave that decision to the typed run.

#### Scenario: An unused directive appears alongside a rule finding

- **WHEN** typed lint reports a stale directive without a rule code and a normal rule finding
- **THEN** the launcher returns the findings status and reports both source locations

#### Scenario: A directive suppresses a type-aware rule

- **WHEN** the typed rule needs the directive and the untyped run cannot evaluate the rule
- **THEN** neither run reports the directive as unused

### Requirement: Repairs Preserve Behavior

A lint finding SHALL NOT be repaired by replacing a useful type with `any`, by
a disguised assertion, by an always-true guard, by an empty or boilerplate
reason on a disable directive, by evading mock detection, by deleting or
loosening a negative test, or by removing a runtime check. A repair that
changes emitted code SHALL be made test-first, and every repair SHALL be
reviewed by a reviewer other than its author.

#### Scenario: A repair changes a money or tenant check

- **WHEN** a repair edits code that compares an amount, filters by tenant or checks a permission
- **THEN** a test fails for the wrong amount, tenant or permission before the repair is accepted

#### Scenario: An assertion carries a failure message

- **WHEN** the manual fixer sees a promise assertion whose conversion could discard the message
- **THEN** it preserves the assertion and reports the rule for manual repair

#### Scenario: A repair loosens a test

- **WHEN** a repair replaces an exact assertion with a weaker one
- **THEN** review rejects the repair

### Requirement: Staging Keeps The Author's Selection

The pre-commit hook SHALL check the staged content and SHALL NOT write to the
index or the working tree, so that a commit never gains a change the author did
not stage. It SHALL apply no format and no lint fix.

#### Scenario: A file is partially staged

- **WHEN** a commit includes only some of the changes to a file the hook formats or lints
- **THEN** the hook refuses the commit, names the file and leaves the index and the working tree unchanged

#### Scenario: Staged content is not formatted

- **WHEN** a staged file's content differs from its formatted form
- **THEN** the commit fails and names the format command, and nothing is rewritten

#### Scenario: A staged file has a lint finding

- **WHEN** a staged file has a lint finding
- **THEN** the commit fails, the hook names the fix command, and nothing is rewritten

### Requirement: Developer Feedback Reports Its Scope

The contributor guide and the canonical Ultracite skill SHALL direct authors to
the repository commands. They SHALL distinguish fast, untyped feedback from
the typed repository lint gate and its Query, shadcn and residual ESLint
checks. The agent edit hook SHALL use installed tools, apply formatting only,
report lint findings and leave an edit available when a tool fails.

#### Scenario: An agent edits an eligible source file

- **WHEN** the harness invokes the registered edit hook for an eligible file
- **THEN** it runs the formatter once and reports any rewrite
- **AND** untyped lint feedback leaves the lint repair to the author
- **AND** an unavailable tool is reported without blocking the edit

#### Scenario: A checkout lacks the formatter or the lint launcher

- **WHEN** an agent edits an eligible file in a checkout where Oxfmt or the lint launcher is not installed
- **THEN** the hook names each missing tool the edit needs and the files it did not format or lint, and exits successfully
- **AND** it still runs the tool that is installed

#### Scenario: An editor reports no findings

- **WHEN** an author needs to verify the complete repository policy
- **THEN** the contributor guidance directs them to the root `bun run lint` command
- **AND** the root command runs typed Oxlint and all three ESLint bridges

#### Scenario: A contributor saves a file

- **WHEN** a contributor saves a file with the checked-in editor settings
- **THEN** the editor leaves formatting and lint fixes to explicit commands
- **AND** the workspace offers Oxc for formatting and the root classic TypeScript SDK for the language service
