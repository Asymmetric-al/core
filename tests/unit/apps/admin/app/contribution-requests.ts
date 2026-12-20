import { vi } from "vitest";

export function contributionRequests() {
  const failures: Error[] = [];

  function serveGift(
    id: string | null,
    respond: (
      path: string,
      init?: RequestInit,
    ) => Promise<Pick<Response, "ok" | "json">>,
    allowWrite = false,
  ) {
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";

      const detail =
        id !== null &&
        method === "GET" &&
        path === `/api/admin/contribution-operations/${id}`;

      const action =
        allowWrite &&
        method === "POST" &&
        path === "/api/admin/contribution-operations/actions";

      try {
        if (!detail && !action) {
          throw new Error(`Unexpected request: ${method} ${path}`);
        }

        return await respond(path, init);
      } catch (error) {
        failures.push(
          new Error(`Failed request: ${method} ${path}`, { cause: error }),
        );
        throw error;
      }
    });
  }

  function verifyRequests() {
    vi.unstubAllGlobals();

    if (failures.length > 0) {
      throw new AggregateError(
        failures.splice(0),
        "Contribution requests failed",
      );
    }
  }

  return { serveGift, verifyRequests };
}
