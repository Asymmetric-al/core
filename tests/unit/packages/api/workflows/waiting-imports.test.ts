import { afterEach, describe, expect, it, vi } from "vitest";

import { reportWaitingImportFailure } from "../../../../../packages/api/src/workflows/waiting-imports";

afterEach(() => {
  vi.restoreAllMocks();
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
