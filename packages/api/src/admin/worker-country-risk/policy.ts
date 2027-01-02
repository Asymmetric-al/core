import { answerWith } from "./answers";
import {
  EXPOSURE_NOTICE,
  adoptBodySchema,
  adoptedAnswerSchema,
  countryRiskAnswerSchema,
  keepBodySchema,
  keptAnswerSchema,
  policyBodySchema,
} from "./contract";
import { withOperation } from "../../shared/with-operation";
import { bodyOf, notFound, pathId } from "../worker-clearance/answers";

import type { z } from "zod";

type ReviewRoute = { params: Promise<{ reviewId: string }> };

const CHANGE_POLICY = {
  capability: "safety.restrict_publication",
  freshProof: true,
} as const;

const exposureNotice = (answer: z.infer<typeof adoptedAnswerSchema>) =>
  answer.workers_raised + answer.workers_held > 0 ? EXPOSURE_NOTICE : null;

export const GET = withOperation(
  async ({ sessionClient }) =>
    await answerWith(
      "read",
      sessionClient.rpc("read_country_risk"),
      countryRiskAnswerSchema,
      { failure: "Couldn’t load the country-risk policy." },
    ),
  { roleClasses: ["staff"] },
);

export const POST = withOperation(async ({ request, sessionClient }) => {
  const input = await bodyOf(request, policyBodySchema);

  return input.ok
    ? await answerWith(
        "set",
        sessionClient.rpc("set_country_risk", {
          p_changes: input.body.countries.map((row) => ({
            country_code: row.countryCode,
            level: row.level,
          })),
          p_source_ref: input.body.source,
          p_expected_version: input.body.expectedVersion,
          p_request_id: input.body.requestId,
          p_reason: input.body.reason,
        }),
        adoptedAnswerSchema,
        {
          failure: "Couldn’t save the country-risk policy.",
          notice: exposureNotice,
        },
      )
    : input.response;
}, CHANGE_POLICY);

export const POST_ADOPT = withOperation(async ({ request, sessionClient }) => {
  const input = await bodyOf(request, adoptBodySchema);

  return input.ok
    ? await answerWith(
        "adopt",
        sessionClient.rpc("adopt_country_risk_seed", {
          p_seed_version: input.body.seedVersion,
          p_expected_version: input.body.expectedVersion,
          p_request_id: input.body.requestId,
          p_reason: input.body.reason,
        }),
        adoptedAnswerSchema,
        {
          failure: "Couldn’t adopt this country list.",
          notice: exposureNotice,
        },
      )
    : input.response;
}, CHANGE_POLICY);

export const POST_KEEP = withOperation<ReviewRoute>(
  async ({ request, sessionClient }, context) => {
    const reviewId = pathId((await context?.params)?.reviewId);

    if (reviewId === null) {
      return notFound();
    }

    const input = await bodyOf(request, keepBodySchema);

    return input.ok
      ? await answerWith(
          "keep",
          sessionClient.rpc("keep_country_risk_review", {
            p_review_id: reviewId,
            p_note: input.body.note,
          }),
          keptAnswerSchema,
          { failure: "Couldn’t save your review." },
        )
      : input.response;
  },
  { roleClasses: ["staff"] },
);
