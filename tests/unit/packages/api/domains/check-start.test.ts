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

  it.each([
    [
      "PostgREST's form, microseconds and a colon offset",
      "2026-12-05T10:00:00.123456+00:00",
    ],
    ["whole seconds", "2026-12-05T10:00:00+00:00"],
    ["a space for the T and a short offset", "2026-12-05 10:00:00.1+05"],
    ["a Z offset", "2026-12-05T10:00:00.5Z"],
  ])("accepts the database's full timestamp: %s", async (_label, issued) => {
    const { client } = clientAnswering({ data: issued, error: null });
    await expect(issueDomainCheckStart(client)).resolves.toBe(issued);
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
    ["a bare digit that Date.parse reads as a year", "1"],
    ["a bare year", "2026"],
    ["a date with no time", "2026-12-05"],
    ["a time with no offset", "2026-12-05T10:00:00.123456"],
    ["an empty string", ""],
    ["a time with an offset but no seconds", "2026-12-05T10:00+00:00"],
    ["a time with words around it", "at 2026-12-05T10:00:00+00:00"],
  ])("throws when the answer is %s", async (_label, data) => {
    const { client } = clientAnswering({ data, error: null });
    await expect(issueDomainCheckStart(client)).rejects.toBeInstanceOf(
      DomainWorkerCommandError,
    );
  });
});
