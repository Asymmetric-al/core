# Delta for Eve Admin Workspace Shell

## MODIFIED Requirements

### Requirement: Workspace Access And Controls Are Server Role-Gated

The server MUST admit to the workspace only a verified Asym platform operator
(ADR-0228) whose current session has a confirmed second factor. The same check
MUST guard every Eve API again, for reading governance state, run summaries and
model policy as well as for changing them, the emergency stop included
(ADR-0241). Administering a tenant MUST NOT be enough for any of it. Client
visibility MUST NOT be an authorization mechanism.

#### Scenario: A person who is not a platform operator requests the workspace

- **WHEN** a verified user who is not a platform operator requests
  `/settings/eve`, a tenant administrator included
- **THEN** the server redirects the user to the no-access surface
- **AND** the Client Component and controls are not rendered as an authority boundary

#### Scenario: A tenant administrator calls an Eve API directly

- **WHEN** a tenant administrator who is not a platform operator reads Eve's
  governance state or model policy, changes the policy, or triggers the
  emergency stop
- **THEN** the API denies the request
- **AND** nothing is read or changed
