import { X509Certificate } from "node:crypto";

import { ENVIRONMENT_MARKERS } from "../../../packages/api/src/health/release-contract.mjs";
import {
  KNOWN_PROJECT_REFS,
  PRODUCTION_CANDIDATE_PROJECT_REF,
} from "../../lib/database-project-ref.mjs";

export { PRODUCTION_CANDIDATE_PROJECT_REF } from "../../lib/database-project-ref.mjs";

export function releaseEnvironmentsFor(
  /** @type {string | null} */ productionCandidateRef,
) {
  const candidate =
    productionCandidateRef === null ? [] : [productionCandidateRef];

  return Object.freeze({
    production: Object.freeze({
      markers: ENVIRONMENT_MARKERS,
      forbiddenRefs: Object.freeze([KNOWN_PROJECT_REFS.preview, ...candidate]),
      rebuild: "first-only",
    }),
    preview: Object.freeze({
      markers: Object.freeze(["disposable"]),
      forbiddenRefs: Object.freeze([
        KNOWN_PROJECT_REFS.development,
        ...candidate,
      ]),
      rebuild: "disposable",
    }),
  });
}

export const RELEASE_ENVIRONMENTS = releaseEnvironmentsFor(
  PRODUCTION_CANDIDATE_PROJECT_REF,
);

export class ReleaseStopError extends Error {
  constructor(message) {
    super(message);
    this.name = "ReleaseStopError";
  }
}

function stop(message) {
  throw new ReleaseStopError(message);
}

const PEM_CERTIFICATE =
  /-----BEGIN CERTIFICATE-----\n[\s\S]*?\n-----END CERTIFICATE-----/g;

export function readDatabaseCa(
  pem,
  { now = new Date(), name = "RELEASE_DATABASE_SSL_CA" } = {},
) {
  const text = String(pem ?? "")
    .replaceAll("\r\n", "\n")
    .trim();

  const blocks = text.match(PEM_CERTIFICATE) ?? [];

  if (blocks.length === 0) {
    stop(
      `${name} holds no PEM certificate. Set it to the project's CA certificate, the PEM from its Database settings.`,
    );
  }

  if (blocks.length > 1) {
    stop(
      `${name} holds ${blocks.length} certificates; it must hold exactly one, the project's CA.`,
    );
  }

  if (text !== blocks[0]) {
    stop(
      `${name} holds something besides one certificate. It must hold the project's CA certificate and nothing else.`,
    );
  }

  let certificate;

  try {
    certificate = new X509Certificate(blocks[0]);
  } catch (error) {
    stop(
      `${name}'s certificate cannot be read (${error?.code ?? "not a certificate"}).`,
    );
  }

  const found = `subject ${certificate.subject.replaceAll("\n", ", ")}, SHA-256 ${certificate.fingerprint256}`;

  if (!certificate.ca) {
    stop(
      `${name} holds a certificate that is not a CA (${found}). Set it to the project's CA certificate from its Database settings.`,
    );
  }

  if (now < new Date(certificate.validFrom)) {
    stop(
      `${name}'s CA is not valid until ${certificate.validFrom} (${found}).`,
    );
  }

  if (now > new Date(certificate.validTo)) {
    stop(
      `${name}'s CA expired on ${certificate.validTo} (${found}). Take the current CA from the project's Database settings and follow "If the CA is rotated or expires" in docs/ops/release-job.md.`,
    );
  }

  return `${blocks[0]}\n`;
}
