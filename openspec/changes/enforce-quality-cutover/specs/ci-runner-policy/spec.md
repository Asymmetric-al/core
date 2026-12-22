## ADDED Requirements

### Requirement: Native Windows toolchain qualification

Core SHALL recognize the literal GitHub-hosted `windows-2025` runner only for the `windows-toolchain` job of `windows-toolchain.yml`. The job SHALL use pinned actions, read-only repository access, no repository secrets and no stored checkout credentials. It SHALL accept only selected same-repository toolchain pull requests and manual dispatches. The approved self-hosted reachability set SHALL remain empty, with existing Ubuntu workloads and required checks unchanged.

#### Scenario: A toolchain change needs a native cold run

- **WHEN** the Windows job checks out a candidate
- **THEN** it verifies the actual runtime versions and performs a frozen copyfile installation without restoring a dependency cache
- **AND** it runs residual lint and typed program tests first and again warm before testing compiler, lint launcher and Git hook behavior
- **AND** either run failing fails the job without retry

#### Scenario: An unrelated job requests Windows

- **WHEN** another workflow or job requests the Windows label, or the qualification job uses an expression, group, matrix label or self-hosted runner
- **THEN** the existing runner guard rejects the placement

#### Scenario: A fork changes the toolchain

- **WHEN** the pull request comes from a different repository
- **THEN** the qualification job does not run
