import { readHasLiveSiteHead } from "@asym/api/cms/publish/reads";
import { describe, expect, it, vi } from "vitest";

const input = {
  tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  docKind: "page" as const,
  docId: "11111111-1111-4111-8111-111111111111",
};

describe("AL-2680 WP7 3b item 15: the delete guard reads the publish hold or refuses", () => {
  it("a client that cannot call the hold answers unreadable and reads no table, so a pending first publish is never taken for clear", async () => {
    const from = vi.fn(() => {
      throw new Error("the guard must not read a table in place of the hold");
    });

    await expect(readHasLiveSiteHead({ from } as never, input)).resolves.toBe(
      "unreadable",
    );
    expect(from).not.toHaveBeenCalled();
  });

  it("a client that can call the hold passes its answer through, and anything else is unreadable", async () => {
    for (const [data, expected] of [
      ["live", "live"],
      ["publishing", "publishing"],
      ["clear", "clear"],
      ["maybe", "unreadable"],
      [null, "unreadable"],
    ] as const) {
      const rpc = vi.fn(async () => ({ data, error: null }));
      await expect(
        readHasLiveSiteHead({ rpc, from: vi.fn() } as never, input),
      ).resolves.toBe(expected);
      expect(rpc).toHaveBeenCalledWith("web_studio_publish_hold", {
        p_tenant_id: input.tenantId,
        p_doc_kind: "page",
        p_doc_id: input.docId,
      });
    }

    const failing = vi.fn(async () => ({
      data: null,
      error: { code: "42501", message: "refused" },
    }));

    await expect(
      readHasLiveSiteHead({ rpc: failing, from: vi.fn() } as never, input),
    ).resolves.toBe("unreadable");
  });
});
