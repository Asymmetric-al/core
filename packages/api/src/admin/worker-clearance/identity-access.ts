import { answerWith, bodyOf, invalid, notFound, pathId } from "./answers";
import {
  accessRequestBodySchema,
  changedSchema,
  decisionBodySchema,
  emergencyBodySchema,
  identityAccessAnswerSchema,
  identityAnswerSchema,
  identityWithPhotoAnswerSchema,
  revealBodySchema,
  reviewBodySchema,
  startedEmergencySchema,
  startedRequestSchema,
} from "./contract";
import { reportIdentityEmergency } from "./emergency-alert";
import { withOperation } from "../../shared/with-operation";

type PartyRoute = { params: Promise<{ partyId: string }> };

type GrantRoute = { params: Promise<{ grantId: string }> };

const STAFF = { roleClasses: ["staff"] } as const;
const STAFF_WITH_PROOF = { ...STAFF, freshProof: true } as const;

const partyIdOf = async (context?: PartyRoute) =>
  pathId((await context?.params)?.partyId);

const grantIdOf = async (context?: GrantRoute) =>
  pathId((await context?.params)?.grantId);

export const GET = withOperation(async ({ request, sessionClient }) => {
  const ids = request.nextUrl.searchParams.getAll("partyId");
  const worker = pathId(ids[0]);

  if (ids.length > 1 || (ids.length === 1 && worker === null)) {
    return invalid("Choose one worker.");
  }

  return await answerWith(
    "access",
    sessionClient.rpc(
      "read_identity_access",
      worker === null ? {} : { p_party_id: worker },
    ),
    identityAccessAnswerSchema,
    { failure: "Couldn’t load access to legal names." },
  );
}, STAFF);

export const POST_REVEAL = withOperation<PartyRoute>(
  async ({ auth, request, sessionClient }, context) => {
    const partyId = await partyIdOf(context);

    if (partyId === null) {
      return notFound();
    }

    const photoFlags = request.nextUrl.searchParams.getAll("includePhoto");

    if (
      photoFlags.length > 1 ||
      (photoFlags.length === 1 && photoFlags[0] !== "1")
    ) {
      return invalid("Choose whether to include the photo.");
    }

    const input = await bodyOf(request, revealBodySchema);

    if (!input.ok) {
      return input.response;
    }

    return photoFlags[0] === "1"
      ? await answerWith(
          "reveal",
          sessionClient.rpc("reveal_worker_identity_with_photo", {
            p_tenant_id: auth.tenantId,
            p_party_id: partyId,
            p_reason: input.body.reason,
          }),
          identityWithPhotoAnswerSchema,
          { failure: "Couldn’t open this worker’s legal name." },
        )
      : await answerWith(
          "reveal",
          sessionClient.rpc("reveal_worker_identity", {
            p_tenant_id: auth.tenantId,
            p_party_id: partyId,
            p_reason: input.body.reason,
          }),
          identityAnswerSchema,
          { failure: "Couldn’t open this worker’s legal name." },
        );
  },
  STAFF,
);

export const POST_REQUEST = withOperation<PartyRoute>(
  async ({ request, sessionClient }, context) => {
    const partyId = await partyIdOf(context);

    if (partyId === null) {
      return notFound();
    }

    const input = await bodyOf(request, accessRequestBodySchema);

    return input.ok
      ? await answerWith(
          "request",
          sessionClient.rpc("request_identity_access", {
            p_party_id: partyId,
            p_request_id: input.body.requestId,
            p_reason: input.body.reason,
            p_days: input.body.days,
          }),
          startedRequestSchema,
          { failure: "Couldn’t send your request.", status: 201 },
        )
      : input.response;
  },
  STAFF,
);

export function createEmergencyStart(report = reportIdentityEmergency) {
  return withOperation<PartyRoute>(
    async ({ auth, request, sessionClient }, context) => {
      const partyId = await partyIdOf(context);

      if (partyId === null) {
        return notFound();
      }

      const input = await bodyOf(request, emergencyBodySchema);

      return input.ok
        ? await answerWith(
            "start-emergency",
            sessionClient.rpc("start_identity_emergency", {
              p_party_id: partyId,
              p_request_id: input.body.requestId,
              p_reason: input.body.reason,
            }),
            startedEmergencySchema,
            {
              failure: "Couldn’t start emergency access.",
              status: 201,
              onAnswer: () => report(auth.tenantId),
            },
          )
        : input.response;
    },
    STAFF_WITH_PROOF,
  );
}

export const POST_EMERGENCY = createEmergencyStart();

export const POST_DECISION = withOperation<GrantRoute>(
  async ({ request, sessionClient }, context) => {
    const grantId = await grantIdOf(context);

    if (grantId === null) {
      return notFound();
    }

    const input = await bodyOf(request, decisionBodySchema);

    if (!input.ok) {
      return input.response;
    }

    const days = input.body.allow ? input.body.days : null;

    return await answerWith(
      "decide",
      sessionClient.rpc("decide_identity_access", {
        p_grant_id: grantId,
        p_allow: input.body.allow,
        p_days: days,
        p_until_revoked: input.body.allow && days === null,
      }),
      changedSchema,
      { failure: "Couldn’t save your decision." },
    );
  },
  STAFF_WITH_PROOF,
);

export const DELETE = withOperation<GrantRoute>(
  async ({ sessionClient }, context) => {
    const grantId = await grantIdOf(context);

    return grantId === null
      ? notFound()
      : await answerWith(
          "end",
          sessionClient.rpc("end_identity_access", { p_grant_id: grantId }),
          changedSchema,
          { failure: "Couldn’t end this access." },
        );
  },
  STAFF,
);

export const POST_REVIEW = withOperation<GrantRoute>(
  async ({ request, sessionClient }, context) => {
    const grantId = await grantIdOf(context);

    if (grantId === null) {
      return notFound();
    }

    const input = await bodyOf(request, reviewBodySchema);

    return input.ok
      ? await answerWith(
          "review",
          sessionClient.rpc("review_identity_emergency", {
            p_grant_id: grantId,
            p_note: input.body.note,
          }),
          changedSchema,
          { failure: "Couldn’t save your review." },
        )
      : input.response;
  },
  STAFF,
);
