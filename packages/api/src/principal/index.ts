import "server-only";

export {
  AssignmentReaderError,
  PrincipalDeniedError,
  createRpcAssignmentReader,
  resolveActiveAssignment,
  resolveActivePrincipal,
} from "@asym/auth/principal";

export type { AssignmentRpcClient } from "@asym/auth/principal";

export { toHumanProjectionAssignment } from "./projection";

export {
  resolveServiceAccountCeiling,
  resolveServiceAccountContext,
} from "./service-account";

export type {
  ExpectedServiceAccount,
  OwnerAssignmentRow,
  OwnerCapabilityReader,
  ServiceAccountContextRef,
  ServiceAccountContextResult,
  ServiceAccountDenyReason,
  ServiceAccountDeps,
  ServiceAccountGrantRow,
  ServiceAccountReader,
  ServiceAccountRow,
} from "./service-account";

export type {
  ActiveAssignment,
  AssignmentDenyReason,
  AssignmentReader,
  AssignmentRow,
  AssignmentSelection,
  ExternalPrincipal,
  HumanPrincipal,
  PlatformOperatorPrincipal,
  Principal,
  PrincipalKind,
  ResolveAssignmentInput,
  ResolveAssignmentResult,
  RoleClass,
  ServiceAccountPrincipal,
  SessionIdentity,
} from "./types";
