import {
  assert,
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  markWebStudioRefusal,
  readWebStudioRefusal,
  WEB_STUDIO_REFUSAL_HEADER,
  webStudioRefusalAfterError,
} from "../../../apps/admin/src/cms/auth/web-studio-refusal";

import {
  BasePayload,
  createPayloadRequest,
  getPayload,
  handleEndpoints,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { isString } from "../../../apps/admin/lib/value-guards";

const USER = "00000000-0000-4000-8000-0000000000a1";
const TENANT_A = "00000000-0000-0000-0000-000000000001";
const TENANT_B = "00000000-0000-0000-0000-000000000002";
const ASSIGNMENT = "00000000-0000-4000-8000-000000000201";
const ASSET = "6b3b7f6e-9f0a-4c1d-8e2f-3a4b5c6d7e8f";
const FIXTURE_ASSET = "a1b2c3d4-0000-1111-2222-333344445555";

type CustodyRow = {
  id: string;
  tenant_id: string;
  status: string;
  ministry?: boolean;
};

type CustodyRead = {
  table: string;
  select?: string;
  id?: string;
  tenant_id?: string;
  ministry_media_uploads?: null;
};

interface CustodyFixture {
  session: boolean;
  failure: "returned" | "rejected" | null;
  rows: CustodyRow[];
  readError: null | { message: string };
  headers: Record<string, string>;
  reads: CustodyRead[];
}

const store = vi.hoisted(() => {
  const custody: CustodyFixture = {
    session: true,
    failure: null,
    rows: [],
    readError: null,
    headers: {},
    reads: [],
  };

  return {
    ...custody,
    receiptError: "",
    register:
      vi.fn<
        typeof import("../../../apps/admin/src/cms/ports/service-port").registerMediaRecord
      >(),
    remove:
      vi.fn<
        typeof import("../../../apps/admin/src/cms/ports/service-port").deleteMediaRecord
      >(),
  };
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Web Studio needs a caller session and recorded custody filters without opening an Auth session or sending media reads to Supabase.
vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(
    (
      _url: string,
      _key: string,
      options: { global?: { headers?: Record<string, string> } },
    ) => {
      store.headers = options.global?.headers ?? {};

      return {
        auth: {
          getSession: async () => {
            if (store.failure === "rejected") {
              throw new Error("offline");
            }

            return {
              data: { session: store.session ? { user: { id: USER } } : null },
              error: store.failure ? new Error("offline") : null,
            };
          },
        },
        rpc: async () => ({
          data: store.rows
            .filter((row) => row.id === ASSET && row.tenant_id === TENANT_A)
            .map((row) => ({
              assetId: row.id,
              status: row.status,
              reason: null,
              operationId: null,
              registered: false,
              startedAt: new Date().toISOString(),
              resumeUntil: null,
              details: null,
              byteSize: 1024,
              mimeType: "image/jpeg",
            })),
          error: store.receiptError ? { code: store.receiptError } : null,
        }),
        from: (table: string) => {
          const filters: CustodyRead = { table };

          const chain = {
            select: (columns: string) => {
              filters.select = columns;

              return chain;
            },
            eq: (column: "id" | "tenant_id", value: string) => {
              filters[column] = value;

              return chain;
            },
            is: (column: "ministry_media_uploads", value: null) => {
              filters[column] = value;

              return chain;
            },
            maybeSingle: async () => {
              store.reads.push({ ...filters });

              if (store.readError) {
                return { data: null, error: store.readError };
              }

              const row = store.rows.find(
                (candidate) =>
                  table === "media_assets" &&
                  candidate.id === filters.id &&
                  !(
                    candidate.ministry &&
                    filters.ministry_media_uploads === null
                  ) &&
                  candidate.tenant_id === filters.tenant_id,
              );

              return { data: row ?? null, error: null };
            },
          };

          return chain;
        },
      };
    },
  ),
}));

type Handler =
  (typeof import("../../../apps/admin/src/cms/media-endpoints"))["webStudioMediaRegisterEndpoint"]["handler"];

let register: Handler;
let remove: Handler;
let paths: string[];

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  const module = await import("../../../apps/admin/src/cms/media-endpoints");
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;
  const endpoints = module.createMediaEndpoints(store.register, store.remove);
  register = endpoints.register.handler;
  remove = endpoints.remove.handler;
  paths = [
    `${module.webStudioMediaRegisterEndpoint.method} ${module.webStudioMediaRegisterEndpoint.path}`,
    `${module.webStudioMediaRemoveEndpoint.method} ${module.webStudioMediaRemoveEndpoint.path}`,
  ];
}, 60_000);

beforeEach(() => {
  store.receiptError = "";
  store.session = true;
  store.failure = null;
  store.rows = [];
  store.readError = null;
  store.headers = {};
  store.reads = [];
  store.register.mockReset();
  store.register.mockImplementation(async (_payload, input) => ({ ...input }));
  store.remove.mockReset();
  store.remove.mockResolvedValue(undefined);
});

const editor = {
  id: USER,
  collection: "principal-links",
  tenantId: TENANT_A,
  assignmentId: ASSIGNMENT,
  staffRole: "development",
  isTenantAdmin: false,
};

const payload = new BasePayload();

async function makeReq(
  body: unknown,
  {
    user = editor,
    contentType = "application/json",
  }: { user?: typeof editor | null; contentType?: string } = {},
) {
  return await createPayloadRequest({
    payload,
    user,
    req: new Request("https://admin.test/web-studio/api/web-studio/media/x", {
      method: "POST",
      headers: { "content-type": contentType, cookie: "sb-token=1" },
      body: isString(body) ? body : JSON.stringify(body),
    }),
  });
}

async function call(handler: Handler, ...args: Parameters<typeof makeReq>) {
  const response = await handler(await makeReq(...args));

  const body: unknown = await response.json();

  return { status: response.status, body };
}

describe("a second session check during a Web Studio request", () => {
  const key = "studio-second-read";
  let rest: BasePayload;

  beforeAll(async () => {
    rest = await getPayload({
      config: payload.config,
      key,
      disableDBConnect: true,
      disableOnInit: true,
    });
    rest.authStrategies = [
      { name: "editor", authenticate: () => ({ user: editor }) },
    ];
  });

  afterAll(async () => {
    await rest.destroy();
  });

  it.each([
    [
      "publish",
      {
        siteId: TENANT_A,
        page: { docId: ASSET, versionId: ASSIGNMENT },
        reach: "listed",
      },
    ],
    ["publish-result", { siteId: TENANT_A, requestKey: ASSIGNMENT }],
    [
      "withdraw",
      {
        siteId: TENANT_A,
        docKind: "page",
        docId: ASSET,
        reason: "Retract",
        expectedReleaseId: ASSIGNMENT,
      },
    ],
    ["media/register", { assetId: ASSET, alt: "Alt" }],
    ["media/remove", { assetId: ASSET }],
  ] as const)(
    "answers %s with a retryable outage or a definite end of session",
    async (path, body) => {
      store.session = false;

      const send = () =>
        handleEndpoints({
          config: payload.config,
          payloadInstanceCacheKey: key,
          request: new Request(
            `https://admin.test/web-studio/api/web-studio/${path}`,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                cookie: "sb-token=1",
              },
              body: JSON.stringify(body),
            },
          ),
        });

      const ended = await send();

      expect(ended.status).toBe(401);
      expect(ended.headers.get(WEB_STUDIO_REFUSAL_HEADER)).toBe("no_session");

      for (const failure of ["returned", "rejected"] as const) {
        store.failure = failure;
        const response = await send();

        expect.soft(response.status, failure).toBe(503);
        expect
          .soft(response.headers.has(WEB_STUDIO_REFUSAL_HEADER), failure)
          .toBe(false);
        await expect.soft(response.json()).resolves.toMatchObject({
          message:
            "Web Studio couldn't verify your access just now. Try again.",
        });
      }
    },
  );
});

describe("the media library's registration and removal under /web-studio/api (WP6 rest, pull request 2)", () => {
  it.each([
    ["42501", 403],
    ["08006", 503],
  ] as const)(
    "returns the upload check refusal for %s before writing",
    async (code, status) => {
      store.rows = [{ id: ASSET, tenant_id: TENANT_A, status: "ready" }];
      store.receiptError = code;
      await expect(
        call(register, { assetId: ASSET, alt: "Photo" }),
      ).resolves.toEqual({
        status,
        body: { error: "We can’t check your uploads right now." },
      });
      expect(store.register).not.toHaveBeenCalled();
    },
  );

  it("acknowledges the library details only if the record still matches what the editor saw", async () => {
    store.rows = [{ id: ASSET, tenant_id: TENANT_A, status: "ready" }];
    const saved = { alt: "Edited", credit: null, folder: null };
    const choice = { assetId: ASSET, alt: "Original", saved };
    store.register.mockResolvedValueOnce({ id: ASSET, ...saved });
    await expect(call(register, choice)).resolves.toMatchObject({
      status: 200,
    });
    store.register.mockResolvedValueOnce({
      id: ASSET,
      ...saved,
      alt: "Newer edit",
    });
    await expect(call(register, choice)).resolves.toMatchObject({
      status: 409,
      body: { original: { alt: "Newer edit" }, requested: saved },
    });
  });

  it("confirms a picture whose library text was made longer than an upload may declare", async () => {
    store.rows = [{ id: ASSET, tenant_id: TENANT_A, status: "ready" }];

    const edited = {
      alt: "a".repeat(501),
      credit: "c".repeat(600),
      folder: null,
    };

    const uploaded = { alt: "Original", credit: null, folder: null };
    store.register.mockResolvedValue({ id: ASSET, ...edited });
    await expect(
      call(register, { assetId: ASSET, ...uploaded, saved: edited }),
    ).resolves.toMatchObject({ status: 200 });
    await expect(
      call(register, { assetId: ASSET, ...uploaded }),
    ).resolves.toMatchObject({
      status: 409,
      body: { original: edited, requested: uploaded },
    });
    await expect(
      call(register, { assetId: ASSET, ...edited }),
    ).resolves.toMatchObject({ status: 400 });
  });

  it("shows containment or deletion in the editor only for the selected organization's own library asset", async () => {
    const { readMediaEditorStatus } =
      await import("../../../apps/admin/src/cms/tenancy/core-session");

    const req = await makeReq({});
    const row = { id: ASSET, tenant_id: TENANT_A, status: "contained" };
    store.rows = [row];
    await expect(readMediaEditorStatus(req, ASSET)).resolves.toBe("contained");
    store.rows = [{ ...row, status: "deleted" }];
    await expect(readMediaEditorStatus(req, ASSET)).resolves.toBe("deleted");
    store.rows = [{ ...row, tenant_id: TENANT_B }];
    await expect(readMediaEditorStatus(req, ASSET)).resolves.toBeNull();
    store.rows = [{ ...row, ministry: true }];
    await expect(readMediaEditorStatus(req, ASSET)).resolves.toBeNull();
    store.rows = [row];
    store.readError = { message: "Unavailable" };
    await expect(readMediaEditorStatus(req, ASSET)).resolves.toBeNull();
    store.readError = null;
    store.session = false;
    await expect(readMediaEditorStatus(req, ASSET)).resolves.toBeNull();
    expect(store.register).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
  });

  it("opens the editor with the state Core holds for the stored image", async () => {
    const { MediaNativeEditViewServer } =
      await import("../../../apps/admin/src/cms-ui/web-studio/media/document/MediaNativeEditViewServer");

    store.rows = [{ id: ASSET, tenant_id: TENANT_A, status: "contained" }];

    const view = await MediaNativeEditViewServer({
      doc: { id: ASSET },
      documentSubViewType: "default",
      formState: {},
      initPageResult: { req: await makeReq({}) },
      viewType: "document",
    });

    expect(view).toHaveProperty("props.custody", "contained");
  });

  it("are Payload root endpoints, so they answer under /web-studio/api where the cookie binds the organization", () => {
    expect(paths).toEqual([
      "post /web-studio/media/register",
      "post /web-studio/media/remove",
    ]);
  });

  it("excludes ready ministry uploads from library registration", async () => {
    store.rows = [
      { id: ASSET, tenant_id: TENANT_A, status: "ready", ministry: true },
    ];
    expect(
      (await call(register, { assetId: ASSET, alt: "Update photo" })).status,
    ).toBe(404);
    expect(store.register).not.toHaveBeenCalled();
  });

  it("registers an asset the person's own token reads as ready in this organization, ids and tenant lower-cased", async () => {
    store.rows = [{ id: ASSET, tenant_id: TENANT_A, status: "ready" }];

    const { status, body } = await call(register, {
      assetId: ASSET.toUpperCase(),
      alt: "  A well  ",
      credit: "Field team",
    });

    expect(status).toBe(200);
    expect(body).toEqual({ id: ASSET });
    expect(store.register).toHaveBeenCalledExactlyOnceWith(payload, {
      id: ASSET,
      tenantId: TENANT_A,
      alt: "A well",
      credit: "Field team",
      folder: null,
    });
    expect(store.reads).toEqual([
      expect.objectContaining({
        table: "media_assets",
        id: ASSET,
        tenant_id: TENANT_A,
      }),
      expect.objectContaining({
        table: "media_assets",
        id: ASSET,
        tenant_id: TENANT_A,
      }),
    ]);
    expect(store.headers).toMatchObject({
      "x-asym-tenant": TENANT_A,
      "x-asym-assignment": ASSIGNMENT,
    });
  });

  it.each([
    [
      "another organization's asset",
      { id: ASSET, tenant_id: TENANT_B, status: "ready" },
    ],
    ["a deleted asset", { id: ASSET, tenant_id: TENANT_A, status: "deleted" }],
    [
      "an asset still uploading",
      { id: ASSET, tenant_id: TENANT_A, status: "uploading" },
    ],
    ["a failed asset", { id: ASSET, tenant_id: TENANT_A, status: "failed" }],
    ["an id with no asset", null],
  ])("refuses %s and writes nothing", async (_label, row) => {
    store.rows = row ? [row] : [];
    const { status } = await call(register, { assetId: ASSET, alt: "Alt" });
    expect(status).toBeGreaterThanOrEqual(400);
    expect(store.register).not.toHaveBeenCalled();
  });

  it("refuses a person without web_studio.edit, a missing session, a bad body and a failed read, writing nothing", async () => {
    store.rows = [{ id: ASSET, tenant_id: TENANT_A, status: "ready" }];
    await expect(
      register(
        await makeReq(
          { assetId: ASSET, alt: "Alt" },
          { user: { ...editor, staffRole: "viewer" } },
        ),
      ),
    ).rejects.toMatchObject({ name: "Forbidden" });
    await expect(
      register(await makeReq({ assetId: ASSET, alt: "Alt" }, { user: null })),
    ).rejects.toMatchObject({ name: "Forbidden" });
    store.session = false;
    const ended = await makeReq({ assetId: ASSET, alt: "Alt" });
    await expect(register(ended)).rejects.toMatchObject({ name: "Forbidden" });
    expect(readWebStudioRefusal(ended)).toBe("no_session");
    store.session = true;
    expect(
      (await call(register, { assetId: "not-an-id", alt: "Alt" })).status,
    ).toBe(400);
    expect((await call(register, { assetId: ASSET, alt: "   " })).status).toBe(
      400,
    );
    expect(
      (await call(register, { assetId: ASSET, alt: "Alt", tenant: TENANT_B }))
        .status,
    ).toBe(400);
    expect(
      (await call(register, "{}", { contentType: "text/plain" })).status,
    ).toBe(415);
    store.readError = { message: "connection reset" };
    expect((await call(register, { assetId: ASSET, alt: "Alt" })).status).toBe(
      503,
    );
    expect(store.register).not.toHaveBeenCalled();
  });

  it("shows the saved and submitted details when another edit won, without replacing either", async () => {
    store.rows = [{ id: ASSET, tenant_id: TENANT_A, status: "ready" }];
    const original = { alt: "Saved", credit: "Editor", folder: null };
    const requested = { alt: "Typed", credit: null, folder: "Village" };

    store.register.mockResolvedValueOnce({ id: ASSET, ...original });
    await expect(
      call(register, { assetId: ASSET, ...requested }),
    ).resolves.toMatchObject({ status: 409, body: { original, requested } });
  });

  it("never confirms a library write if deletion won during registration", async () => {
    store.rows = [{ id: ASSET, tenant_id: TENANT_A, status: "ready" }];
    store.register.mockImplementationOnce(async (_payload, input) => {
      store.rows = [{ id: ASSET, tenant_id: TENANT_A, status: "deleted" }];

      return { ...input };
    });

    await expect(
      call(register, { assetId: ASSET, alt: "Image" }),
    ).resolves.toMatchObject({ status: 409 });
  });

  it("answers a registration the service port refuses without claiming success", async () => {
    store.rows = [{ id: ASSET, tenant_id: TENANT_A, status: "ready" }];
    store.register.mockRejectedValueOnce(
      new Error("The media row belongs to another organization."),
    );
    const { status } = await call(register, { assetId: ASSET, alt: "Alt" });
    expect(status).toBe(409);
  });

  it("a retry after a failed registration registers once more through the idempotent service port", async () => {
    store.rows = [{ id: ASSET, tenant_id: TENANT_A, status: "ready" }];
    store.register.mockRejectedValueOnce(new Error("connection terminated"));
    await expect(
      call(register, { assetId: ASSET, alt: "Alt" }),
    ).rejects.toThrow("connection terminated");
    expect((await call(register, { assetId: ASSET, alt: "Alt" })).status).toBe(
      200,
    );
    expect(store.register).toHaveBeenCalledTimes(2);
    expect(store.register.mock.calls.map((args) => args[1].id)).toEqual([
      ASSET,
      ASSET,
    ]);
  });

  it("removes the record of a deleted asset, giving the service port the organization", async () => {
    store.rows = [{ id: ASSET, tenant_id: TENANT_A, status: "deleted" }];

    const { status, body } = await call(remove, {
      assetId: ASSET.toUpperCase(),
    });

    expect(status).toBe(200);
    expect(body).toEqual({ id: ASSET });
    expect(store.remove).toHaveBeenCalledWith(payload, ASSET, TENANT_A);
  });

  it("removes a record with no stored file, as the fixtures' non-RFC ids have", async () => {
    const { status } = await call(remove, {
      assetId: FIXTURE_ASSET.toUpperCase(),
    });

    expect(status).toBe(200);
    expect(store.remove).toHaveBeenCalledWith(payload, FIXTURE_ASSET, TENANT_A);
  });

  it("refuses to remove the record of a file that is still stored, writing nothing", async () => {
    store.rows = [{ id: ASSET, tenant_id: TENANT_A, status: "ready" }];
    const { status } = await call(remove, { assetId: ASSET });
    expect(status).toBe(409);
    expect(store.remove).not.toHaveBeenCalled();
  });

  it("answers another organization's record as a record that is not there: nothing to remove in this organization", async () => {
    store.remove.mockRejectedValueOnce(
      new Error("The media row belongs to another organization."),
    );
    await expect(call(remove, { assetId: ASSET })).resolves.toEqual({
      status: 200,
      body: { id: ASSET },
    });
  });

  it("refuses removal without web_studio.edit, without a session and when the read fails", async () => {
    await expect(
      remove(await makeReq({ assetId: ASSET }, { user: null })),
    ).rejects.toMatchObject({ name: "Forbidden" });
    store.session = false;
    const ended = await makeReq({ assetId: ASSET });
    await expect(remove(ended)).rejects.toMatchObject({ name: "Forbidden" });
    expect(readWebStudioRefusal(ended)).toBe("no_session");
    store.session = true;
    store.readError = { message: "timeout" };
    expect((await call(remove, { assetId: ASSET })).status).toBe(503);
    expect(store.remove).not.toHaveBeenCalled();
  });

  it("answers an id of another organization's media as it answers an id that exists nowhere, on remove and on register (round 2, G2)", async () => {
    store.remove.mockResolvedValueOnce(undefined);
    const absentRemove = await call(remove, { assetId: ASSET });
    store.remove.mockRejectedValueOnce(
      new Error("The media row belongs to another organization."),
    );
    const foreignRemove = await call(remove, { assetId: ASSET });
    expect(foreignRemove).toEqual(absentRemove);

    store.rows = [];
    const absentRegister = await call(register, { assetId: ASSET, alt: "Alt" });
    store.rows = [{ id: ASSET, tenant_id: TENANT_B, status: "ready" }];

    const foreignRegister = await call(register, {
      assetId: ASSET,
      alt: "Alt",
    });

    expect(foreignRegister).toEqual(absentRegister);
    expect(store.register).not.toHaveBeenCalled();
  });

  it.each([
    ["scope_mismatch", 409],
    ["no_session", 401],
    ["no_selection", 403],
  ] as const)(
    "turns the strategy's %s into the status and header every Web Studio refusal carries, so the reload or sign-in dialog opens (fix round F5)",
    async (refusal, status) => {
      for (const handler of [register, remove]) {
        const req = await makeReq(
          { assetId: ASSET, alt: "Alt" },
          { user: null },
        );

        markWebStudioRefusal(req, refusal);

        const error = await Promise.resolve(handler(req)).catch(
          (error_: unknown) => error_,
        );

        expect(error).toMatchObject({ name: "Forbidden" });

        assert.instanceOf(error, Error);

        const answer = await webStudioRefusalAfterError({
          context: req.context,
          error,
          req,
        });

        expect(answer).toMatchObject({ status });
        expect(req.responseHeaders?.get(WEB_STUDIO_REFUSAL_HEADER)).toBe(
          refusal,
        );
      }

      expect(store.register).not.toHaveBeenCalled();
      expect(store.remove).not.toHaveBeenCalled();
    },
  );

  it("R6: refuses registration (404) and removal before deletion (409) without 500 when media custody status is contained", async () => {
    store.rows = [{ id: ASSET, tenant_id: TENANT_A, status: "contained" }];

    const registerRes = await call(register, {
      assetId: ASSET,
      alt: "Contained photo",
    });

    expect(registerRes.status).toBe(404);
    expect(store.register).not.toHaveBeenCalled();

    const removeRes = await call(remove, { assetId: ASSET });
    expect(removeRes.status).toBe(409);
    expect(store.remove).not.toHaveBeenCalled();
  });
});
