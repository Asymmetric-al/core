import { describe, expect, it, vi } from "vitest";

import {
  DomainWorkerCommandError,
  issueDomainCheckStart,
  type DomainWorkerRpcClient,
} from "../../../../../packages/api/src/identity/domains";

function clientAnswering(answer: {
  data: unknown;
  error: { code?: string; message?: string } | null;
}) {
  const rpc = vi.fn(async () => answer);
  return { rpc, client: { rpc } satisfies DomainWorkerRpcClient };
}

describe("the start of a domain check is issued by the database (AL-2671 N5 part 2 PR 1c)", () => {
  it("asks issue_domain_check_start with no arguments and returns the time the database issued, unchanged", async () => {
    const issued = "2026-12-05T10:00:00.123456+00:00";
    const { rpc, client } = clientAnswering({ data: issued, error: null });
    await expect(issueDomainCheckStart(client)).resolves.toBe(issued);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("issue_domain_check_start");
  });

  it("throws when the database refuses the ask", async () => {
    const { client } = clientAnswering({
      data: null,
      error: { code: "PGRST202", message: "function not found" },
    });
    await expect(issueDomainCheckStart(client)).rejects.toBeInstanceOf(
      DomainWorkerCommandError,
    );
  });

  it.each([
    ["nothing", null],
    ["a number", 1_733_392_800_000],
    ["text that is not a time", "soon"],
    ["an object", { at: "2026-12-05T10:00:00Z" }],
  ])("throws when the answer is %s", async (_label, data) => {
    const { client } = clientAnswering({ data, error: null });
    await expect(issueDomainCheckStart(client)).rejects.toBeInstanceOf(
      DomainWorkerCommandError,
    );
  });
});
