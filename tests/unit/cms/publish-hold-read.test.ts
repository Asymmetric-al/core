import { createClient } from "@supabase/supabase-js";
import type { Database } from "@asym/database/types";
import { readHasLiveSiteHead } from "@asym/api/cms/publish/reads";
import { describe, expect, it, vi } from "vitest";

function holdClient(data: string | null, status = 200) {
  return createClient<Database>("https://example.supabase.co", "anon-key", {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      fetch: async () =>
        Response.json(
          status === 200 ? data : { code: "42501", message: "refused" },
          { status },
        ),
    },
  });
}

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

    const client = holdClient(null);
    Object.defineProperty(client, "rpc", { value: undefined });
    vi.spyOn(client, "from").mockImplementation(from);
    await expect(readHasLiveSiteHead(client, input)).resolves.toBe(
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
      const client = holdClient(data);
      const rpc = vi.spyOn(client, "rpc");
      await expect(readHasLiveSiteHead(client, input)).resolves.toBe(expected);
      expect(rpc).toHaveBeenCalledWith("web_studio_publish_hold", {
        p_tenant_id: input.tenantId,
        p_doc_kind: "page",
        p_doc_id: input.docId,
      });
    }

    const failing = holdClient(null, 403);

    await expect(readHasLiveSiteHead(failing, input)).resolves.toBe(
      "unreadable",
    );
  });
});
