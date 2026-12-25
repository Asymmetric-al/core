import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { parseAdminContributionsParams } from "../../../../../packages/api/src/admin/contributions/query";
import { listAdminContributions } from "../../../../../packages/api/src/admin/contributions/service";

const pad = (n: number) => String(n).padStart(4, "0");

const giftReadArgs = z.looseObject({
  p_search_donor_ids: z.array(z.string()).nullish(),
});

type GiftRead = z.infer<typeof giftReadArgs>;

const donorSearchArgs = z.object({ p_limit: z.number() });

function database(matching: number, hasDonorSearch = true) {
  const donors = Array.from({ length: matching }, (_, i) => ({
    id: `donor-${pad(matching - i)}`,
  }));

  const donorReads: URLSearchParams[] = [];
  const giftReads: GiftRead[] = [];

  const session = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    const searched = pathname === "/rest/v1/rpc/search_donor_ids";

    if (searched && !hasDonorSearch) {
      return Response.json({ code: "PGRST202" }, { status: 404 });
    }

    if (searched || pathname === "/rest/v1/donors") {
      donorReads.push(searchParams);

      const limit = searched
        ? donorSearchArgs.parse(await new Request(input, init).json()).p_limit
        : Number(searchParams.get("limit") ?? donors.length);

      const ordered =
        searchParams.get("order") === "id.asc"
          ? donors.toSorted((a, b) => a.id.localeCompare(b.id))
          : donors;

      return Response.json(ordered.slice(0, limit));
    }

    if (pathname === "/rest/v1/account_links") {
      return Response.json([]);
    }

    if (pathname === "/rest/v1/rpc/staff_contribution_list") {
      giftReads.push(giftReadArgs.parse(await new Request(input, init).json()));

      return Response.json([]);
    }

    if (pathname === "/rest/v1/rpc/staff_receipt_delivery_states") {
      return Response.json([]);
    }

    throw new Error(`Unexpected request ${pathname}`);
  });

  return { session, donorReads, giftReads };
}

function searchedDonorIds(giftRead: GiftRead | undefined) {
  return giftRead?.p_search_donor_ids ?? [];
}

const search = (term: string) =>
  parseAdminContributionsParams(new URLSearchParams({ q: term }));

describe("contributions search over matching donors (FR-05, SD-07: no silent cut at 200 donors)", () => {
  it.each([
    ["with the donor search function (FR-76)", true],
    ["without it", false],
  ])(
    "says the search was cut when more than 200 donors match, and searches the first 200 by id every time, in a database %s",
    async (_database, hasDonorSearch) => {
      const mock = database(201, hasDonorSearch);

      const result = await listAdminContributions(
        mock.session,
        "tenant-1",
        search("gmail"),
      );

      expect(result.searchTruncated).toBe(true);
      expect(mock.donorReads[0]?.get("order")).toBe("id.asc");

      const ids = searchedDonorIds(mock.giftReads[0]);

      expect(ids).toHaveLength(200);
      expect(ids[0]).toBe("donor-0001");
      expect(ids.at(-1)).toBe("donor-0200");
    },
  );

  it("says the search is whole when 200 donors or fewer match, and when there is no search", async () => {
    const exactly = database(200);

    await expect(
      listAdminContributions(exactly.session, "tenant-1", search("gmail")),
    ).resolves.toMatchObject({ searchTruncated: false });
    expect(searchedDonorIds(exactly.giftReads[0])).toHaveLength(200);

    const none = database(0);

    await expect(
      listAdminContributions(
        none.session,
        "tenant-1",
        parseAdminContributionsParams(new URLSearchParams()),
      ),
    ).resolves.toMatchObject({ searchTruncated: false });
  });
});
