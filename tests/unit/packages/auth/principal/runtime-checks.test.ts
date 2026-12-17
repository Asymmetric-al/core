import { describe, expect, it } from "vitest";

import { TA, TB, U1, failingReader, fakeReader, row } from "./fixtures";
import { resolveActiveAssignment } from "../../../../../packages/auth/principal/assignment";
import {
  AssignmentReaderError,
  createRpcAssignmentReader,
  withReadErrorCause,
} from "../../../../../packages/auth/principal/reader";

const no = (reason: string) => ({ ok: false, reason });

const lookalike = (text: string) => ({ toString: () => text });

describe("resolveActiveAssignment: runtime checks behind the declared types", () => {
  it.each([
    ["an array row", [row(TA, "donor").id]],
    [
      "an id that only prints as one",
      { ...row(TA, "donor"), id: lookalike(TB) },
    ],
    [
      "a tenant that only prints as one",
      { ...row(TA, "donor"), tenant_id: lookalike(TA) },
    ],
    [
      "a role that only prints as one",
      { ...row(TA, "donor"), role: lookalike("donor") },
    ],
    [
      "a sub-role that only prints as one",
      { ...row(TA, "staff", "finance"), staff_role: lookalike("finance") },
    ],
    ["a numeric flag", { ...row(TA, "staff", "hr"), is_tenant_admin: 1 }],
  ])("refuses the whole read for %s", async (_label, bad) => {
    await expect(
      resolveActiveAssignment(
        { userId: U1, roleClass: "donor" },
        fakeReader([
          row(TB, "donor"),
          // @ts-expect-error AL-2728: Exercise rejection of array rows, string lookalikes and numeric flags.
          bad,
        ]),
      ),
    ).resolves.toEqual(no("reader_error"));
  });

  it("selects the sole row, and refuses two as ambiguous", async () => {
    const first = row(TA, "staff", "finance");
    const second = row(TB, "staff", "hr");

    await expect(
      resolveActiveAssignment(
        { userId: U1, roleClass: "staff" },
        fakeReader([first]),
      ),
    ).resolves.toMatchObject({
      ok: true,
      selection: "sole",
      assignment: { assignmentId: first.id },
    });
    await expect(
      resolveActiveAssignment(
        { userId: U1, roleClass: "staff" },
        fakeReader([first, second]),
      ),
    ).resolves.toEqual(no("ambiguous"));
  });
});

describe("createRpcAssignmentReader: a failed call is a truthy error", () => {
  it.each([false, 0, "", null, undefined])(
    "reads the rows when the error is %j",
    async (providerError) => {
      const rows = [row(TA, "donor")];

      const reader = createRpcAssignmentReader({
        rpc: async () => ({ data: rows, error: providerError }),
      });

      await expect(reader.listActiveAssignments()).resolves.toBe(rows);
    },
  );

  it("throws with the error as its cause when the error is truthy", async () => {
    const error = { code: "42501", message: "denied" };

    const reader = createRpcAssignmentReader({
      rpc: async () => ({ data: [], error }),
    });

    await expect(reader.listActiveAssignments()).rejects.toMatchObject({
      name: "AssignmentReaderError",
      cause: error,
    });
  });
});

describe("withReadErrorCause", () => {
  it("passes a successful read through and remembers nothing", async () => {
    const rows = [row(TA, "donor")];
    const { reader, readError } = withReadErrorCause(fakeReader(rows));

    await expect(reader.listActiveAssignments()).resolves.toBe(rows);
    expect(readError()).toBeUndefined();
  });

  it("rethrows and remembers the wrapped provider error", async () => {
    const cause = { code: "57014" };
    const thrown = new AssignmentReaderError("failed", { cause });
    const { reader, readError } = withReadErrorCause(failingReader(thrown));

    await expect(reader.listActiveAssignments()).rejects.toBe(thrown);
    expect(readError()).toBe(cause);
  });

  it("rethrows and remembers the reader error itself when it wraps nothing", async () => {
    const thrown = new AssignmentReaderError("non-array");
    const { reader, readError } = withReadErrorCause(failingReader(thrown));

    await expect(reader.listActiveAssignments()).rejects.toBe(thrown);
    expect(readError()).toBe(thrown);
  });

  it("rethrows and remembers any other thrown error", async () => {
    const thrown = new TypeError("fetch failed");
    const { reader, readError } = withReadErrorCause(failingReader(thrown));

    await expect(reader.listActiveAssignments()).rejects.toBe(thrown);
    expect(readError()).toBe(thrown);
  });

  it.each(["string rejection", 42, null])(
    "rethrows %j and remembers nothing a diagnostic could read",
    async (thrown) => {
      const { reader, readError } = withReadErrorCause(failingReader(thrown));

      await expect(reader.listActiveAssignments()).rejects.toBe(thrown);
      expect(readError()).toBeUndefined();
    },
  );
});
