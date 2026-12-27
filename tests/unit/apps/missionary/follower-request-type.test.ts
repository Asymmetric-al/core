import { describe, expect, it } from "vitest";

import { followerResponse } from "../../../../apps/missionary/app/feed/feed-model";

function parseDonorId(donorId: unknown) {
  return followerResponse.safeParse({
    requests: [
      {
        id: "request-1",
        donor_id: donorId,
        name: "Anonymous partner",
        avatar_url: null,
        is_donor: true,
        access_level: "view",
        status: "pending",
        created_at: "2026-11-25T00:00:00.000Z",
        initials: "AP",
      },
    ],
  });
}

describe("AL-2678 WP5 part 2-r2s, ruling Q3: a hidden follow request carries no donor id, and the missionary app accepts it", () => {
  it("accepts a request whose donor_id is null, as the follower-request routes answer for a hidden requester", () => {
    expect(parseDonorId(null).data?.requests?.[0]?.donor_id).toBeNull();
  });

  it("accepts a request whose donor_id is a string and keeps it", () => {
    expect(parseDonorId("donor-1").data?.requests?.[0]?.donor_id).toBe(
      "donor-1",
    );
  });

  it("refuses a donor_id of another type, naming the field", () => {
    expect(parseDonorId(42).error?.issues).toMatchObject([
      { path: ["requests", 0, "donor_id"] },
    ]);
  });
});
