import { Socket } from "node:net";
import { beforeEach, afterEach, vi } from "vitest";

export function receiptRequests() {
  const errors: unknown[] = [];

  function deny(message: string): never {
    const error = new Error(message);
    errors.push(error);
    throw error;
  }

  const outgoing = vi.fn<typeof fetch>(async () =>
    deny("Unexpected receipt fetch"),
  );

  beforeEach(() => {
    outgoing.mockReset();
    vi.stubGlobal("fetch", outgoing);
    vi.spyOn(Socket.prototype, "connect").mockImplementation(() => {
      deny("Unexpected receipt connection");
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();

    if (
      outgoing.mock.settledResults.some((result) => result.type !== "fulfilled")
    ) {
      errors.push(new Error("Unsettled or rejected receipt request"));
    }

    if (errors.length > 0) {
      throw new AggregateError(
        errors.splice(0),
        "Unexpected receipt transport",
      );
    }
  });

  return outgoing;
}
