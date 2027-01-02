import "server-only";

export { resolveProjection } from "./resolver";

export { loadLegalEntityFacts } from "./legal-entities";

export { loadPortalFieldPolicy, projectPortalRow } from "./portal";

export {
  WITHHELD_WORKER_FUND_NAME,
  assertNoRestrictedLegalNameLeak,
  toPublicFundProjection,
  toPublicProjection,
} from "./public-firewall";

export type {
  PublicFundFacts,
  PublicProjection,
  PublicReachCeiling,
  PublicationSubject,
} from "./public-firewall";

export {
  SECURITY_LEVELS,
  effectiveSensitivity,
  isIdentityProtected,
  securityLevelRank,
  strictestSecurityLevel,
} from "./security-level";

export type { SecurityLevel } from "./security-level";

export type { PortalAssignment, ProjectPortalRowInput } from "./portal";

export type {
  ContextFacts,
  CurrentSourceFact,
  FieldRestriction,
  HumanProjectionContext,
  IdentityAccess,
  NhiProjectionContext,
  NotApplicable,
  OperatorProjectionContext,
  PredicateResult,
  ProjectionBinding,
  ProjectionCeiling,
  ProjectionContext,
  ProjectionInput,
  ProjectionOperation,
  ProjectionPredicate,
  ProjectionResult,
  PublicProjectionContext,
  RowScope,
  SecurityScope,
} from "./types";
