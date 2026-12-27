import "server-only";

export { resolveProjection } from "./resolver";

export { loadLegalEntityFacts } from "./legal-entities";

export { loadPortalFieldPolicy, projectPortalRow } from "./portal";

export type { PortalAssignment, ProjectPortalRowInput } from "./portal";

export type {
  ContextFacts,
  CurrentSourceFact,
  FieldRestriction,
  HumanProjectionContext,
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
} from "./types";
