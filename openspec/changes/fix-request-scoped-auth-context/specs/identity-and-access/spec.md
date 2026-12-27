# Identity and access change

## MODIFIED Requirements

### Requirement: Identity, Tenant, And Role Resolve Server-Side

The platform MUST establish identity, tenant, and role server-side. A person's request requires a validated session. An agent outside the app requires its own credential (ADR-0224). The client MUST NOT assert identity, tenant, or role.

Every clause in `openspec/contracts/identity-and-access.md#contract-8f2718c90641c2950a79` MUST apply without exception.

#### Scenario: A protected operation runs

- WHEN a person's request reaches a protected server operation
- THEN the server validates the session and resolves the acting profile,
  tenant, role, and memberships before executing
- AND the operation uses that server-resolved context, not client-supplied
  identity, tenant, or role

#### Scenario: An unauthenticated request hits a protected route

- GIVEN no valid session exists and the demo bypass is not enabled
- WHEN the request reaches a protected route for a signed-in person
- THEN the platform denies or redirects to authentication
- AND it does not fall through to another tenant's context

Current-user identity and authorization resolution MUST use the validated caller's authority and MUST NOT depend on the presence of an administrative service credential. Failure to read the profile or active tenant memberships MUST deny protected access; it MUST NOT authorize through a profile-role fallback when membership resolution is unavailable.

#### Scenario: CMS administrative credentials are configured

- WHEN a valid user signs in while an unrelated administrative service credential is configured
- THEN current-user profile and membership resolution uses the validated caller's authority
- AND the result is the same as without that administrative credential

#### Scenario: Authorization data cannot be resolved

- WHEN profile or membership resolution reports an error
- THEN the server denies protected access
- AND it does not fall back to a privileged profile role

#### Scenario: Membership data is outside the acting tenant

- WHEN a membership does not match the acting tenant or is inactive
- THEN it grants no role or capability in the resolved context
