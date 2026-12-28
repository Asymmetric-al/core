import { afterEach, describe, expect, it, vi } from "vitest";

import {
  reportWaitingImportFailure,
  requestWaitingImports,
} from "../../../../../packages/api/src/workflows/waiting-imports";
import {
  clientOf,
  outbox,
  start,
} from "../../../acceptance/issue-2547/harness";
import { memoryWorld } from "../../../acceptance/issue-2547/memory-world";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("asking again for waiting imports (AL-2571)", () => {
  it("counts a ministry that fails, and still asks for the other one", async () => {
    const world = memoryWorld();
    const { dispatcher, events } = outbox();
    const broken = await start(world, { tenantId: world.A, subjectId: "one" });
    const works = await start(world, { tenantId: world.B, subjectId: "two" });

    const client = clientOf({
      ...world,
      rpc: async (name, args) => {
        if (name === "list_given_up_import_starts") {
          return {
            data: [
              { tenant_id: world.A, request_id: broken },
              { tenant_id: world.B, request_id: works },
            ],
          };
        }

        if (name !== "request_waiting_import") {
          return await world.rpc(name, args);
        }

        if (args.p_dispatch_request_id === broken) {
          return { code: "57014", message: "canceled" };
        }

        if (args.p_expected_tenant_id !== world.B) {
          throw new Error("Wrong ministry");
        }

        const requests = await world.requests();

        return {
          data: {
            outcome: "requested",
            request: requests.find(({ id }) => id === works) ?? null,
          },
        };
      },
    });

    await expect(
      requestWaitingImports({ client, dispatcher }),
    ).resolves.toEqual({ requested: 1, failed: 1 });
    expect(events).toHaveLength(1);
  });
});

describe("a waiting import that could not be asked for again (AL-2571)", () => {
  it("is reported by its code alone, also when the error tracker is down", () => {
    const logged = vi.spyOn(console, "error").mockReturnValue();
    const capture = vi.fn<(error: Error) => void>();

    reportWaitingImportFailure(capture);

    expect(capture).toHaveBeenCalledExactlyOnceWith(
      new Error("waiting_import_request_failed"),
    );

    capture.mockImplementation(() => {
      throw new Error("tracker down");
    });
    reportWaitingImportFailure(capture);

    expect(logged.mock.calls).toEqual([
      ["[imports-migration] waiting_import_request_failed"],
      ["[imports-migration] waiting_import_request_failed"],
      ["[imports-migration] error_tracker_unavailable"],
    ]);
  });
});
