import { answerWith } from "./answers";
import {
  EXPOSURE_NOTICE,
  createBodySchema,
  createdAnswerSchema,
  lowerBodySchema,
  loweredAnswerSchema,
  readCountryBodySchema,
  workerCountryAnswerSchema,
  workerCountryBodySchema,
  workerCountrySetAnswerSchema,
} from "./contract";
import { withOperation } from "../../shared/with-operation";
import { bodyOf, notFound, pathId } from "../worker-clearance/answers";
import { normalizesToNothing } from "../workers/safety-text";

type PartyRoute = { params: Promise<{ partyId: string }> };

const SAFETY = { capability: "safety.restrict_publication" } as const;

const partyIdOf = async (context?: PartyRoute) =>
  pathId((await context?.params)?.partyId);

const textOrNull = (value: string | null) =>
  value === null || normalizesToNothing(value) ? null : value;

export const PUT_COUNTRY = withOperation<PartyRoute>(
  async ({ request, sessionClient }, context) => {
    const partyId = await partyIdOf(context);

    if (partyId === null) {
      return notFound();
    }

    const input = await bodyOf(request, workerCountryBodySchema);

    return input.ok
      ? await answerWith(
          "set-country",
          sessionClient.rpc("set_worker_country", {
            p_party_id: partyId,
            p_country_code: input.body.countryCode,
            p_reason: input.body.reason,
          }),
          workerCountrySetAnswerSchema,
          {
            failure: "Couldn’t save this worker’s country.",
            notice: (answer) =>
              answer.raised || answer.needs_alias ? EXPOSURE_NOTICE : null,
          },
        )
      : input.response;
  },
  SAFETY,
);

export const POST_READ_COUNTRY = withOperation<PartyRoute>(
  async ({ request, sessionClient }, context) => {
    const partyId = await partyIdOf(context);

    if (partyId === null) {
      return notFound();
    }

    const input = await bodyOf(request, readCountryBodySchema);

    return input.ok
      ? await answerWith(
          "read-country",
          sessionClient.rpc("read_worker_country", {
            p_party_id: partyId,
            p_reason: input.body.reason,
          }),
          workerCountryAnswerSchema,
          { failure: "Couldn’t open this worker’s country." },
        )
      : input.response;
  },
  { roleClasses: ["staff"] },
);

export const POST_LOWER = withOperation<PartyRoute>(
  async ({ request, sessionClient }, context) => {
    const partyId = await partyIdOf(context);

    if (partyId === null) {
      return notFound();
    }

    const input = await bodyOf(request, lowerBodySchema);

    return input.ok
      ? await answerWith(
          "lower",
          sessionClient.rpc("lower_worker_protection", {
            p_party_id: partyId,
            p_expected_level: input.body.expectedLevel,
            p_security_level: input.body.level,
            p_clear_do_not_publish: input.body.clearDoNotPublish,
            p_consented_on: input.body.consentedOn,
            p_consent_evidence: input.body.consentEvidence,
            p_reason: input.body.reason,
          }),
          loweredAnswerSchema,
          { failure: "Couldn’t lower this worker’s protection." },
        )
      : input.response;
  },
  { ...SAFETY, freshProof: true },
);

export const POST_CREATE = withOperation(async ({ request, sessionClient }) => {
  const input = await bodyOf(request, createBodySchema);

  return input.ok
    ? await answerWith(
        "create",
        sessionClient.rpc("create_worker_in_country", {
          p_display_name: input.body.displayName,
          p_legal_name: input.body.legalName,
          p_country_code: input.body.countryCode,
          p_real_country: textOrNull(input.body.realCountry),
          p_precise_location: textOrNull(input.body.preciseLocation),
          p_security_level: input.body.level,
          p_public_alias: textOrNull(input.body.alias),
          p_legal_entity_id: input.body.legalEntityId,
          p_reason: input.body.reason,
          p_alias_is_pseudonym: input.body.aliasIsPseudonym,
        }),
        createdAnswerSchema,
        { failure: "Couldn’t create this worker.", status: 201 },
      )
    : input.response;
}, SAFETY);
