export { requireCrmAccess } from "./auth/access";

export {
  CRM_IDENTITY_CONCEPTS,
  getCrmIdentityConcept,
} from "./identity/concepts";

export {
  buildIdentityFingerprint,
  scoreDuplicateCandidate,
} from "./mapping/duplicates";

export type {
  CrmIdentityConcept,
  CrmIdentityConceptId,
  CrmIdentityLinkPolicy,
} from "./identity/concepts";

export type {
  CrmIdentityFingerprint,
  CrmIdentityFingerprintInput,
  CrmSourceEntityType,
  DuplicateConfidence,
  DuplicateRecommendation,
  DuplicateScore,
} from "./mapping/types";

export type { ActorContext, CrmAction, CrmResourceType } from "./types";
