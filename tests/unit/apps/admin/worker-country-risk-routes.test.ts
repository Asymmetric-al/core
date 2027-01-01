import { describe, expect, it } from "vitest";

import * as adopt from "../../../../apps/admin/app/api/admin/worker-country-risk/adopt/route";
import * as keep from "../../../../apps/admin/app/api/admin/worker-country-risk/reviews/[reviewId]/keep/route";
import * as root from "../../../../apps/admin/app/api/admin/worker-country-risk/route";
import * as reveal from "../../../../apps/admin/app/api/admin/worker-country-risk/workers/[partyId]/country/reveal/route";
import * as country from "../../../../apps/admin/app/api/admin/worker-country-risk/workers/[partyId]/country/route";
import * as lower from "../../../../apps/admin/app/api/admin/worker-country-risk/workers/[partyId]/lower/route";
import * as create from "../../../../apps/admin/app/api/admin/worker-country-risk/workers/route";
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
});
