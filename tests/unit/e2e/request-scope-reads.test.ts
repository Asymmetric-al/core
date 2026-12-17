import { assert, describe, expect, it, vi } from "vitest";

import { collectReads } from "../../e2e/helpers/request-scope-reads";

import type { ObservedResponse } from "../../e2e/helpers/request-scope-reads";

function pageResponses() {
  const on = vi.fn<Parameters<typeof collectReads>[0]["on"]>();

  return {
    page: { on },
    emit: (response: ObservedResponse) => {
      expect(on).toHaveBeenCalledOnce();

      const registration = on.mock.calls[0];
      assert.isDefined(registration);
      expect(registration[0]).toBe("response");

      return registration[1](response);
    },
  };
}

describe("collectReads", () => {
  it.each([401, 200])(
    "records status %i before a response body finishes",
    async (status) => {
      const { page, emit } = pageResponses();

      const reads = collectReads(page, /^\/api\/admin\/users$/, "status");

      const json = vi.fn(() => new Promise<unknown>(() => {}));

      const reading = emit({
        request: () => ({ method: () => "GET", headers: () => ({}) }),
        url: () => "http://localhost/api/admin/users?limit=100",
        status: () => status,
        json,
      });

      expect(reads).toMatchObject([
        { path: "/api/admin/users?limit=100", status },
      ]);
      expect(json).not.toHaveBeenCalled();
      await reading;
    },
  );

  it("keeps the response body for readers that check the returned data", async () => {
    const { page, emit } = pageResponses();

    const reads = collectReads(page, /^\/api\/donor\/portal$/);

    const body = { portal: { donor: { id: "donor-1" } } };

    const reading = emit({
      request: () => ({ method: () => "GET", headers: () => ({}) }),
      url: () => "http://localhost/api/donor/portal",
      status: () => 200,
      json: async () => body,
    });

    expect(reads).toEqual([]);
    await Promise.all([
      reading,
      vi.waitFor(() =>
        expect(reads).toMatchObject([{ status: 200, json: body }]),
      ),
    ]);
  });
});
