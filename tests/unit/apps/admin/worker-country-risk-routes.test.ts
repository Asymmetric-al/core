import { describe, expect, it } from "vitest";
import { z } from "zod";

import * as adopt from "../../../../apps/admin/app/api/admin/worker-country-risk/adopt/route";
import * as keep from "../../../../apps/admin/app/api/admin/worker-country-risk/reviews/[reviewId]/keep/route";
import * as root from "../../../../apps/admin/app/api/admin/worker-country-risk/route";
import * as reveal from "../../../../apps/admin/app/api/admin/worker-country-risk/workers/[partyId]/country/reveal/route";
import * as country from "../../../../apps/admin/app/api/admin/worker-country-risk/workers/[partyId]/country/route";
import * as lower from "../../../../apps/admin/app/api/admin/worker-country-risk/workers/[partyId]/lower/route";
import * as create from "../../../../apps/admin/app/api/admin/worker-country-risk/workers/route";
import { answerWith } from "../../../../packages/api/src/admin/worker-country-risk/answers";
import * as policy from "../../../../packages/api/src/admin/worker-country-risk/policy";
import * as workers from "../../../../packages/api/src/admin/worker-country-risk/workers";

describe("AL-2687: country-risk routes", () => {
  it("publish exactly the canonical handlers", () => {
    expect({ ...root }).toEqual({ GET: policy.GET, POST: policy.POST });
    expect({ ...adopt }).toEqual({ POST: policy.POST_ADOPT });
    expect({ ...keep }).toEqual({ POST: policy.POST_KEEP });
    expect({ ...country }).toEqual({ PUT: workers.PUT_COUNTRY });
    expect({ ...reveal }).toEqual({ POST: workers.POST_READ_COUNTRY });
    expect({ ...lower }).toEqual({ POST: workers.POST_LOWER });
    expect({ ...create }).toEqual({ POST: workers.POST_CREATE });
  });

  it.each([
    [
      "alias_repeats_known_name",
      "A restricted or high-risk worker's public alias repeats a known name",
      400,
      "ALIAS_ALREADY_KNOWN",
    ],
    [
      "alias_confirmation_refused",
      "A restricted or high-risk worker's public alias cannot be confirmed",
      400,
      "PSEUDONYM_NOT_CONFIRMABLE",
    ],
    [
      null,
      "A restricted or high-risk worker's public alias must differ from the legal name",
      400,
      "ALIAS_IS_LEGAL_NAME",
    ],
    [
      null,
      "A restricted or high-risk worker needs a public alias",
      422,
      "ALIAS_REQUIRED",
    ],
  ])(
    "preserves specific 23514 alias refusals for hint %j -> %s",
    async (hint, message, status, code) => {
      const response = await answerWith(
        "create",
        Promise.resolve({
          data: null,
          error: { code: "23514", hint, message },
        }),
        z.object({ id: z.string() }),
        { failure: "Couldn’t create this worker.", status: 201 },
      );

      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toMatchObject({ code });
    },
  );
});
