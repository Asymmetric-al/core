import { describe, expect, it, vi } from "vitest";
import { runCmsRequest } from "../../fixtures/cms-request";
import {
  afterPageSave,
  finishPageSaves,
} from "../../../apps/admin/src/cms/after-page-save";

describe("Page history after a save", () => {
  it.each([200, 201, 409, 500])(
    "returns the %i response before cleanup and only schedules it on success",
    async (status) => {
      const cleanup = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

      const request = new Request(
        "https://admin.example.org/web-studio/api/pages",
        { method: "POST" },
      );

      const saved = Response.json({ status }, { status });

      const { response, close } = await runCmsRequest(request, () =>
        finishPageSaves(async () => {
          afterPageSave(cleanup);

          return saved;
        }),
      );

      expect(response).toBe(saved);
      expect(cleanup).not.toHaveBeenCalled();
      await close();
      expect(cleanup).toHaveBeenCalledTimes(saved.ok ? 1 : 0);
    },
  );
});
