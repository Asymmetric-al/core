import { KNOWN_PROJECT_REFS, isProjectRef } from "./database-target.mjs";
import {
  PRODUCTION_CANDIDATE_PROJECT_REF,
  RELEASE_ENVIRONMENTS,
  ReleaseStopError,
} from "./release-environment.mjs";

export const SHARED_DEVELOPMENT_ENVIRONMENT = "shared-development";

function stop(message) {
  throw new ReleaseStopError(message);
}

export function sharedDevelopmentTarget(overrides) {
  const {
    candidateRef = PRODUCTION_CANDIDATE_PROJECT_REF,
    environments = RELEASE_ENVIRONMENTS,
  } = overrides ?? {};

  const projectRef = KNOWN_PROJECT_REFS.development;

  if (candidateRef === null) {
    stop(
      "The repository names no production database of its own (PRODUCTION_CANDIDATE_PROJECT_REF), so production still reads shared development and only the release job migrates it.",
    );
  }

  if (
    !isProjectRef(candidateRef) ||
    Object.values(KNOWN_PROJECT_REFS).includes(candidateRef)
  ) {
    stop(
      "The production candidate the repository names is not a project of its own, so shared development cannot be told apart from production.",
    );
  }

  if (!environments.production.forbiddenRefs.includes(projectRef)) {
    stop(
      `The production release may still migrate ${projectRef}. One job migrates a database (ADR-0226): this path opens only once the release environment production forbids that project.`,
    );
  }

  return Object.freeze({
    environment: SHARED_DEVELOPMENT_ENVIRONMENT,
    projectRef,
    policy: Object.freeze({
      markers: Object.freeze(["shared"]),
      forbiddenRefs: Object.freeze([KNOWN_PROJECT_REFS.preview, candidateRef]),
      rebuild: "never",
    }),
  });
}
