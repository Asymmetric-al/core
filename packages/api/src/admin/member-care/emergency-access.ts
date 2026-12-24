import {
  emergencyReasonSchema,
  emergencyReviewSchema,
  emergencyReviewsSchema,
  sealedCareChangeSchema,
  startedEmergencySchema,
} from "@asym/database/sealed-care";

import { reportEmergencyAccess } from "./emergency-alert";
import {
  sealedCareAnswer,
  sealedCareBody,
  sealedCareId,
  sealedCareNotFound,
} from "./sealed-care";
import { withOperation } from "../../shared/with-operation";

type IdRoute = { params: Promise<{ id: string }> };

const CARE_ACCESS = { capability: "care.access" } as const;

export const POST = withOperation<IdRoute>(
  async ({ auth, request, sessionClient }, context) => {
    const personnelId = sealedCareId((await context?.params)?.id);

    if (personnelId === null) {
      return sealedCareNotFound();
    }

    const input = await sealedCareBody(request, emergencyReasonSchema);

    return input.ok
      ? await sealedCareAnswer(
          "start-emergency-access",
          sessionClient.rpc("start_sealed_care_emergency", {
            p_personnel_id: personnelId,
            p_request_id: input.body.requestId,
            p_reason: input.body.reason,
          }),
          startedEmergencySchema,
          {
            failure: "Couldn’t start emergency access.",
            status: 201,
            onAnswer: () => reportEmergencyAccess(auth.tenantId),
          },
        )
      : input.response;
  },
  { ...CARE_ACCESS, freshProof: true },
);

export const DELETE = withOperation<IdRoute>(
  async ({ sessionClient }, context) => {
    const id = sealedCareId((await context?.params)?.id);

    return id === null
      ? sealedCareNotFound()
      : await sealedCareAnswer(
          "end-emergency-access",
          sessionClient.rpc("end_sealed_care_emergency", {
            p_emergency_id: id,
          }),
          sealedCareChangeSchema,
          { failure: "Couldn’t end emergency access." },
        );
  },
  CARE_ACCESS,
);

export const GET_REVIEWS = withOperation(
  async ({ sessionClient }) =>
    await sealedCareAnswer(
      "emergency-reviews",
      sessionClient.rpc("sealed_care_reviews"),
      emergencyReviewsSchema,
      { failure: "Couldn’t load the emergency access to review." },
    ),
  CARE_ACCESS,
);

export const POST_REVIEW = withOperation<IdRoute>(
  async ({ request, sessionClient }, context) => {
    const id = sealedCareId((await context?.params)?.id);

    if (id === null) {
      return sealedCareNotFound();
    }

    const input = await sealedCareBody(request, emergencyReviewSchema);

    return input.ok
      ? await sealedCareAnswer(
          "review-emergency-access",
          sessionClient.rpc("review_sealed_care_emergency", {
            p_review_id: id,
            p_note: input.body.note,
            p_saw_take_over: input.body.sawTakeOver ?? null,
          }),
          sealedCareChangeSchema,
          { failure: "Couldn’t save your review." },
        )
      : input.response;
  },
  CARE_ACCESS,
);
