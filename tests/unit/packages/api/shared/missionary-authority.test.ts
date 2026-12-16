import {
  WORKER_RECORD_NOT_SET_UP,
  WORKER_RECORD_NOT_SET_UP_MESSAGE,
} from "@asym/database/worker-record-state";
import { describe, expect, it } from "vitest";

import { ApiHttpError } from "../../../../../packages/api/src/shared/api-http-error";
import { resolveWorkspaceWorker } from "../../../../../packages/api/src/shared/missionary-authority";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";

function workspaceClient(answer: () => Response) {
  const requests: {
    method: string | undefined;
    url: URL;
    body: RequestInit["body"];
  }[] = [];

  const client = createFakeSupabaseClient((input, init) => {
    requests.push({
      method: init?.method,
      url: postgrestRequestUrl(input),
      body: init?.body,
    });

    return Promise.resolve(answer());
  });

  return { client, requests };
}

async function refusalOf(client: ReturnType<typeof workspaceClient>["client"]) {
  return await resolveWorkspaceWorker(client, {
    tenantId: "tenant-a",
    assignmentId: "assignment-a",
  }).catch((error: unknown) => error);
}

describe("api/shared/missionary-authority resolveWorkspaceWorker", () => {
  it("answers the session's own worker through the caller-token workspace RPC, asking for its id alone and proposing no tenant or assignment of its own", async () => {
    const { client, requests } = workspaceClient(() =>
      Response.json([{ id: "worker-a" }]),
    );

    await expect(
      resolveWorkspaceWorker(client, {
        tenantId: "tenant-a",
        assignmentId: "assignment-a",
      }),
    ).resolves.toBe("worker-a");
    await expect(resolveWorkspaceWorker(client)).resolves.toBe("worker-a");

    expect(
      requests.map(({ method, url, body }) => [
        method,
        url.pathname,
        [...url.searchParams],
        body,
      ]),
    ).toEqual(
      Array.from({ length: 2 }, () => [
        "POST",
        "/rest/v1/rpc/missionary_own_workspace_record",
        [["select", "id"]],
        "{}",
      ]),
    );
  });

  it.each([
    ["no row", []],
    ["a null answer", null],
    ["a worker with an empty id", [{ id: "" }]],
    ["a worker with no id", [{ id: null }]],
  ])(
    "refuses a membership whose workspace RPC answers %s as a worker record not set up",
    async (_case, answer) => {
      const { client, requests } = workspaceClient(() => Response.json(answer));
      const refusal = await refusalOf(client);

      expect(refusal).toBeInstanceOf(ApiHttpError);
      expect(refusal).toMatchObject({
        status: 409,
        code: WORKER_RECORD_NOT_SET_UP,
        message: WORKER_RECORD_NOT_SET_UP_MESSAGE,
      });
      expect(requests).toHaveLength(1);
    },
  );

  it("names a database refusal of an unset worker record as the worker record refusal", async () => {
    const { client } = workspaceClient(() =>
      Response.json(
        {
          code: "P0001",
          message: "missionary_own_workspace_record: no worker",
          details: null,
          hint: "worker_record_not_set_up",
        },
        { status: 400 },
      ),
    );

    const refusal = await refusalOf(client);

    expect(refusal).toBeInstanceOf(ApiHttpError);
    expect(refusal).toMatchObject({
      status: 409,
      code: WORKER_RECORD_NOT_SET_UP,
      message: WORKER_RECORD_NOT_SET_UP_MESSAGE,
    });
  });

  it.each([
    [
      "a refused privilege",
      400,
      {
        code: "42501",
        message: "permission denied for function",
        details: null,
        hint: null,
      },
      403,
      "You do not have permission to perform this action.",
    ],
    [
      "an unknown database failure",
      400,
      {
        code: "XX000",
        message: "the database failed",
        details: null,
        hint: null,
      },
      500,
      "Internal error",
    ],
  ])(
    "surfaces %s through the shared database error policy, keeping the database error as its cause",
    async (_case, httpStatus, body, status, message) => {
      const { client } = workspaceClient(() =>
        Response.json(body, { status: httpStatus }),
      );

      const refusal = await refusalOf(client);

      expect(refusal).toBeInstanceOf(ApiHttpError);
      expect(refusal).toMatchObject({ status, message, cause: body });
    },
  );

  it("refuses two workspace records as a record that cannot be told apart, keeping the client's error as its cause", async () => {
    const { client } = workspaceClient(() =>
      Response.json([{ id: "worker-a" }, { id: "worker-b" }]),
    );

    const refusal = await refusalOf(client);

    expect(refusal).toBeInstanceOf(ApiHttpError);
    expect(refusal).toMatchObject({
      status: 404,
      message: "Record not found.",
      cause: { code: "PGRST116" },
    });
  });
});
