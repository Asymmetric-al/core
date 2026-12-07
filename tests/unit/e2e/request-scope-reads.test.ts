import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

import { collectReads } from "../../e2e/helpers/request-scope-reads";

import type { Page } from "@playwright/test";

describe("collectReads", () => {
  it.each([401, 200])(
    "records status %i before a response body finishes",
    (status) => {
      const page = new EventEmitter();
      const reads = collectReads(
        page as unknown as Page,
        /^\/api\/admin\/users$/,
        "status",
      );
      const json = vi.fn(() => new Promise<unknown>(() => {}));
      page.emit("response", {
        request: () => ({ method: () => "GET", headers: () => ({}) }),
        url: () => "http://localhost/api/admin/users?limit=100",
        status: () => status,
        json,
      });
      expect(reads).toMatchObject([
        { path: "/api/admin/users?limit=100", status },
      ]);
      expect(json).not.toHaveBeenCalled();
    },
  );
  it("keeps the response body for readers that check the returned data", async () => {
    const page = new EventEmitter();
    const reads = collectReads(
      page as unknown as Page,
      /^\/api\/donor\/portal$/,
    );
    const body = { portal: { donor: { id: "donor-1" } } };
    const done = Promise.withResolvers<typeof body>();
    page.emit("response", {
      request: () => ({ method: () => "GET", headers: () => ({}) }),
      url: () => "http://localhost/api/donor/portal",
      status: () => 200,
      json: () => done.promise,
    });
    expect(reads).toEqual([]);
    done.resolve(body);
    await vi.waitFor(() =>
      expect(reads).toMatchObject([{ status: 200, json: body }]),
    );
  });
});
