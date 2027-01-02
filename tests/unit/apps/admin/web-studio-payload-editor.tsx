import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { Activity, useEffect, useMemo } from "react";
import { vi } from "vitest";
import { z } from "zod";

import { postgresAdapter } from "../../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/index.js";
import {
  DefaultEditView,
  DocumentInfoProvider,
  EditDepthProvider,
  EntityVisibilityProvider,
  LivePreviewProvider,
  RootProviders,
  RouterAdapterContext,
  useDocumentDrawer,
  useDocumentDrawerContext,
  useForm,
  useFormModified,
  useServerFunctions,
} from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  BasePayload,
  buildConfig,
  createClientConfig,
  createPayloadRequest,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { getLogger } from "../../../../apps/admin/node_modules/payload/dist/utilities/logger.js";
import { webStudioRefusalResponse } from "../../../../apps/admin/src/cms/auth/web-studio-refusal";
import { EDITING_PATH } from "../../../../apps/admin/src/cms/editor-calls";
import { withOwnEditor } from "../../../../apps/admin/src/cms/own-editor";
import { CreateRetryEditView } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/document-workspace/CreateRetryEditView";
import { MediaNativeEditView } from "../../../../apps/admin/src/cms-ui/web-studio/media/document/MediaNativeEditView";
import { NavigationNativeEditView } from "../../../../apps/admin/src/cms-ui/web-studio/navigation/document/NavigationNativeEditView";
import { PagesNativeEditView } from "../../../../apps/admin/src/cms-ui/web-studio/pages/document/PagesNativeEditView";
import { VersionsLoadedSave } from "../../../../apps/admin/src/cms-ui/web-studio/shell/versions-loaded-save";
import {
  giveTurnBack,
  readTurnsHere,
} from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-loaded-save";
import { WebStudioDocument } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document";
import { AssignmentWatch } from "../../../../packages/database/assignment-watch";
import { StaffIdleLimit } from "../../../../packages/ui/components/staff-idle-limit";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { installStudioBrowser } from "./web-studio-browser";
import { LOCKS_PATH } from "./web-studio-editing-server";

import type { FormState } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import type { Editing } from "../../../../apps/admin/src/cms/editor-calls";
import type {
  EditedCollection,
  EditingServer,
  Values,
} from "./web-studio-editing-server";
import type { ComponentProps, ReactNode } from "react";

export const DOC = "11111111-1111-4111-8111-111111111111";
export const TENANT = "44444444-4444-4444-8444-444444444444";
export const OPENED = "2026-12-01T08:00:00.000Z";
export const PERSON = "00000000-0000-4000-8000-0000000000c1";

const ALL_ALLOWED = {
  create: true,
  delete: true,
  fields: true,
  read: true,
  update: true,
} as const;

export const SITE = "33333333-3333-4333-8333-333333333333";

type StudioUser = NonNullable<
  ComponentProps<typeof RootProviders>["data"]["user"]
>;

function studioUser(): StudioUser {
  return { id: PERSON, collection: "users", email: "editor@example.org" };
}

const FIELDS = {
  forms: ["title"],
  media: ["alt", "credit"],
  navigation: ["label"],
  pages: ["title", "summary"],
} as const;

const textField = (name: string, required = false) => ({
  name,
  required,
  type: "text" as const,
});

const payload = new BasePayload();

payload.config = await buildConfig({
  secret: "studio-editor-test",
  db: postgresAdapter({ pool: {} }),
  telemetry: false,
  routes: { admin: "/web-studio", api: "/web-studio/api" },
  collections: [
    {
      slug: "pages",
      admin: { useAsTitle: "title" },
      fields: [textField("title", true), textField("summary")],
      lockDocuments: { duration: 300 },
      versions: {
        maxPerDoc: 50,
        drafts: {
          autosave: { interval: 2000, showSaveDraftButton: true },
          validate: true,
        },
      },
    },
    {
      slug: "forms",
      admin: { useAsTitle: "title" },
      fields: [textField("title", true)],
      lockDocuments: { duration: 300 },
      versions: false,
    },
    {
      slug: "navigation",
      admin: { useAsTitle: "label" },
      fields: [textField("label", true)],
      lockDocuments: { duration: 300 },
      versions: false,
    },
    {
      slug: "media",
      admin: { useAsTitle: "alt" },
      fields: [textField("alt", true), textField("credit")],
      lockDocuments: { duration: 300 },
      versions: false,
    },
  ],
});

payload.logger = getLogger();

const { i18n } = await createPayloadRequest({ payload, user: null });

const clientConfig = createClientConfig({
  config: payload.config,
  i18n,
  importMap: {},
  user: true,
});

const unlockedClient = {
  ...clientConfig,
  collections: clientConfig.collections.map((entry) =>
    Object.hasOwn(FIELDS, entry.slug)
      ? { ...entry, lockDocuments: false as const }
      : entry,
  ),
};

const bodySchema = z
  .object({
    alt: z.string().optional(),
    label: z.string().optional(),
    summary: z.string().optional(),
    title: z.string().optional(),
  })
  .catchall(z.json())
  .catch({});

type SaveBody = z.infer<typeof bodySchema>;

export type Save = {
  body: SaveBody;
  bytes: string;
  headers: Headers;
  method: string;
  signal: AbortSignal | null;
  url: string;
};

type Answer = (save: Save) => Promise<Response> | Response;

const sentTextSchema = z.string().nullable().catch(null);

const browserForm = await new Response("", {
  headers: { "content-type": "application/x-www-form-urlencoded" },
}).formData();

const PageFormData = window.FormData;

const BrowserFormData = new Proxy(browserForm.constructor, {
  construct(create, [form]: [HTMLFormElement?]) {
    const data = z.custom<FormData>().parse(Reflect.construct(create, []));

    for (const [name, value] of form ? new PageFormData(form) : []) {
      data.append(name, value);
    }

    return data;
  },
});

async function readBody(request: Request) {
  const bytes = await request.clone().text();
  const kind = request.headers.get("content-type") ?? "";

  if (kind.startsWith("application/x-www-form-urlencoded")) {
    return { bytes, body: {} };
  }

  const text = kind.startsWith("multipart/form-data")
    ? sentTextSchema.parse((await request.formData()).get("_payload"))
    : bytes;

  return { bytes, body: text ? bodySchema.parse(JSON.parse(text)) : {} };
}

const clock = { savedAt: Date.parse(OPENED) };

export const saved: Answer = ({ body, url }) => {
  clock.savedAt += 60_000;

  return Response.json({
    doc: {
      ...body,
      id: /[\da-f]{8}-[\da-f-]{27}/.exec(url)?.[0] ?? DOC,
      updatedAt: new Date(clock.savedAt).toISOString(),
    },
    message: "Updated successfully.",
  });
};

type Refusal = {
  errors: {
    data?: {
      acknowledgedAt?: string;
      code?: string;
      collection?: string;
      errors?: { message: string; path: string }[];
      id?: string;
      loadedAt?: string;
      savedAt?: string;
    };
    message: string;
    name?: string;
  }[];
};

export const failed =
  (status: number, body?: Refusal, headers?: Record<string, string>): Answer =>
  () => {
    if (status === 401 && !headers && !body) {
      return webStudioRefusalResponse("no_session");
    }

    const data = body?.errors[0]?.data;

    const checked =
      status === 423 ||
      (status === 400 && Boolean(data?.errors)) ||
      (data?.code === "stale_document" && !data.acknowledgedAt);

    return Response.json(
      body ?? { errors: [{ message: "Something went wrong." }] },
      {
        status,
        headers:
          headers ??
          (checked ? { "x-asym-web-studio-receipt-checked": "1" } : undefined),
      },
    );
  };

export function keepFormOpen() {
  const keep = screen.queryByRole("button", { name: "Keep form open" });

  if (keep) {
    fireEvent.click(keep);
  }
}

export const disconnected: Answer = () => {
  throw new TypeError("Failed to fetch");
};

export const after =
  (ms: number, answer: Answer): Answer =>
  async (save) => {
    await new Promise((resolve) => {
      setTimeout(resolve, ms);
    });

    return await answer(save);
  };

export const savedAs =
  (change: (body: SaveBody) => SaveBody): Answer =>
  (save) =>
    saved({ ...save, body: change(save.body) });

const preferenceSchema = z.object({ value: z.json() });
const askedPictures = z.object({ assetIds: z.array(z.string()) });

type StoredValue = z.infer<typeof preferenceSchema>["value"];

const openGates = new Set<(answer: Answer) => void>();

export function held() {
  const gate = Promise.withResolvers<Answer>();
  openGates.add(gate.resolve);

  const answer: Answer = async (save) => {
    const { signal } = save;

    const aborted = new Promise<never>((_resolve, reject) => {
      signal?.addEventListener("abort", () =>
        reject(new DOMException("Aborted", "AbortError")),
      );
    });

    return await (
      await Promise.race([gate.promise, aborted])
    )(save);
  };

  return { answer, release: gate.resolve };
}

function studioNetwork() {
  const saves: Save[] = [];
  const answers: Answer[] = [];

  const preferences = new Map<string, StoredValue>();

  const historyRequests: URLSearchParams[] = [];

  const network = {
    historyRequests,
    answers,
    canPublish: false,
    losesPreferences: false,
    otherwise: saved,
    preferences,
    saves,
    session: (
      _pathname: string,
      _headers: Headers,
    ): Promise<Response> | Response | null => null,
    fetch: async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const request = input instanceof Request ? input : null;

      const { pathname, search } = new URL(
        input instanceof Request ? input.url : input,
        window.location.href,
      );

      if (
        pathname.endsWith("/page-history") ||
        pathname.endsWith("/menu-history")
      ) {
        historyRequests.push(new URLSearchParams(search));
      }

      const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers ?? request?.headers);

      const { editing } = formStateServer;

      const isAboutEditing =
        pathname.includes(LOCKS_PATH) || pathname.endsWith(EDITING_PATH);

      if (
        /\/api\/(forms|pages|navigation)(\/|$)/.test(pathname) ||
        (editing && (isAboutEditing || /\/api\/media(\/|$)/.test(pathname)))
      ) {
        const save: Save = {
          ...(await readBody(
            new Request(
              request ?? new URL(pathname + search, window.location.href),
              init,
            ),
          )),
          headers,
          method,
          signal: init?.signal ?? request?.signal ?? null,
          url: `${pathname}${search}`,
        };

        if (
          method === "GET" ||
          (editing &&
            (isAboutEditing || headers.has("x-payload-http-method-override")))
        ) {
          return (await editing?.answer(save)) ?? Response.json({ docs: [] });
        }

        if (pathname.includes("/access/")) {
          return Response.json(ALL_ALLOWED);
        }

        saves.push(save);

        return await (answers.shift() ?? network.otherwise)(save);
      }

      const preference = /\/payload-preferences\/([^/]+)$/.exec(pathname)?.[1];

      if (preference) {
        if (network.losesPreferences) {
          throw new TypeError("Failed to fetch");
        }

        if (method === "POST") {
          const { value } = preferenceSchema.parse(
            await new Request(
              request ?? new URL(pathname, window.location.href),
              init,
            ).json(),
          );

          preferences.set(preference, value);
        }

        return Response.json({ value: preferences.get(preference) ?? null });
      }

      if (pathname.endsWith("/web-studio/media/answers")) {
        const { assetIds } = askedPictures.parse(
          await new Request(
            request ?? new URL(pathname, window.location.href),
            init,
          ).json(),
        );

        return Response.json(
          assetIds.map((assetId) => ({
            assetId,
            lastDay: null,
            reason: "unanswered",
            revision: 0,
            safety: null,
            siteId: SITE,
            source: null,
            state: "needs_review",
            website: "Harbor Light",
          })),
        );
      }

      if (pathname.endsWith("/web-studio/heads")) {
        return (
          (await network.session(pathname, headers)) ??
          Response.json({
            canPublish: network.canPublish,
            orgDefaultReach: "listed",
            latestVersionId: null,
            latestVersionUpdatedAt: null,
            siteHost: null,
            head: null,
            siteNavigations: [],
          })
        );
      }

      if (pathname.endsWith("/web-studio/menu-placements")) {
        return (
          (await network.session(pathname, headers)) ??
          Response.json({
            page: { id: new URLSearchParams(search).get("pageId"), title: "" },
            menus: [],
          })
        );
      }

      return (
        (await network.session(pathname, headers)) ??
        Response.json({ user: studioUser() })
      );
    },
  };

  return network;
}

const originalFetch = window.fetch;

export async function closeStudio() {
  cleanup();

  for (const key of readTurnsHere()) {
    giveTurnBack(key);
  }

  for (const release of openGates) {
    release(saved);
  }

  openGates.clear();
  formStatePace.ms = 0;
  formStatePace.failNextDrawer = false;
  formStateServer.answer = null;
  formStateServer.drawerFields = undefined;
  formStateServer.config = undefined;
  formStateServer.editing = undefined;
  formStateServer.load = undefined;
  router.refresh.mockReset();
  refusedFields.clear();
  await vi.advanceTimersByTimeAsync(10_000);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.fetch = originalFetch;
}

export function connectStudio() {
  vi.stubGlobal("FormData", BrowserFormData);
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const network = studioNetwork();
  Reflect.deleteProperty(window, Symbol.for("asym.webStudio.documentFetch"));
  window.fetch = network.fetch;

  return network;
}

const refusedFields = new Map<
  string,
  { errorMessage: string; passesCondition: boolean; valid: false }
>();

const fieldStateSchema = z.looseObject({ value: z.json().optional() });

const formStateRequestSchema = z.object({
  data: z.record(z.string(), z.json()).optional(),
  formState: z.record(z.string(), fieldStateSchema).optional(),
  skipValidation: z.boolean().optional(),
});

function fieldAnswer(
  path: string,
  sent: z.infer<typeof fieldStateSchema>,
  { data, skipValidation }: z.infer<typeof formStateRequestSchema>,
) {
  const value = data && path in data ? data[path] : sent.value;
  const required = path === "title" || path === "label";
  const isEmpty = value === undefined || value === null || value === "";
  const refused = refusedFields.get(path);

  if (refused) {
    return { ...sent, ...refused, value };
  }

  return required && !skipValidation && isEmpty
    ? {
        ...sent,
        errorMessage: "This field is required.",
        valid: false,
        value,
      }
    : { ...sent, errorMessage: undefined, valid: true, value };
}

export const serverFunctions: { args: unknown; name: string }[] = [];

export const formStatePace = { ms: 0, failNextDrawer: false };

type FormStateServer = {
  config?: typeof clientConfig;
  drawerFields?: FormState;
  editing?: EditingServer;
  load?: (collection: EditedCollection, id: string) => Promise<EditorOptions>;
  answer:
    | ((
        args: unknown,
      ) => Promise<{ staleDataState?: { isStale: boolean }; state: FormState }>)
    | null;
};

export const formStateServer: FormStateServer = { answer: null };

export const router = {
  back: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  replace: vi.fn(),
};

const appRouter = {
  ...router,
  bfcacheId: "studio",
  forward: vi.fn(),
  prefetch: vi.fn(),
};

function StudioLink({
  children,
  href,
}: {
  children?: ReactNode;
  href: string;
}) {
  return <a href={href}>{children}</a>;
}

function Adapter({ children }: { children: ReactNode }) {
  const searchParams = new URLSearchParams(window.location.search);

  return (
    <RouterAdapterContext
      value={{
        Link: StudioLink,
        params: {},
        pathname: window.location.pathname,
        router,
        searchParams,
      }}
    >
      <AppRouterContext value={appRouter}>
        <SearchParamsContext value={searchParams}>
          {children}
        </SearchParamsContext>
      </AppRouterContext>
    </RouterAdapterContext>
  );
}

type PayloadForm = Pick<
  ReturnType<typeof useDocumentDrawerContext>,
  "onDuplicate"
> &
  Pick<ReturnType<typeof useServerFunctions>, "getFormState"> &
  ReturnType<typeof useForm> & { modified: boolean };

type OpenForm = { current: PayloadForm | null };

const openForm: OpenForm = { current: null };

export const modifiedSeen: boolean[] = [];

function FormReader() {
  const form = useForm();
  const modified = useFormModified();
  const { onDuplicate } = useDocumentDrawerContext();
  const { getFormState } = useServerFunctions();

  useEffect(() => {
    openForm.current = { ...form, getFormState, modified, onDuplicate };
  });

  useEffect(() => {
    modifiedSeen.push(modified);
  }, [modified]);

  return null;
}

export function payloadForm(): PayloadForm {
  if (!openForm.current) {
    throw new Error("No Payload form is open");
  }

  return openForm.current;
}

export function refuseField(path: string, passesCondition: boolean) {
  const refused = {
    errorMessage: "Not allowed.",
    passesCondition,
    valid: false as const,
  };

  refusedFields.set(path, refused);
  act(() => {
    payloadForm().dispatchFields({
      type: "UPDATE_MANY",
      formState: {
        [path]: { ...payloadForm().getField(path), ...refused },
      },
    });
  });
}

export const LEAVE_LINK = "/web-studio/collections/media";

type PageData = {
  updatedAt?: string;
  values?: Values;
};

type EditorOptions = {
  id?: string;
  autosaved?: boolean;
  beside?: EditorOptions;
  canSave?: boolean;
  collection?: EditedCollection;
  dataId?: string;
  fields?: FormState;
  isLeft?: boolean;
  isTakenOut?: boolean;
  isNew?: boolean;
  isPublished?: boolean;
  otherEditor?: Editing | null;
  pageData?: PageData;
  payloadOnly?: boolean;
  search?: string;
  sessionSignal?: string;
  summaryField?: ReactNode;
  versionId?: string;
  versionView?: ReactNode;
};

const FIRST_PAGE_DATA: PageData = {};

export function sessionDeadlines() {
  const now = Date.now();

  const inHours = (hours: number) =>
    new Date(now + hours * 3_600_000).toISOString();

  return {
    checkedAt: inHours(0),
    endsAt: inHours(12),
    idleEndsAt: inHours(1),
  };
}

function FormEditView(props: ComponentProps<typeof PagesNativeEditView>) {
  return <CreateRetryEditView {...props} collection="forms" />;
}

const EDIT_VIEWS = {
  forms: FormEditView,
  media: MediaNativeEditView,
  navigation: NavigationNativeEditView,
  pages: PagesNativeEditView,
} as const;

export function PageLink({
  id,
  name,
  collection = "pages",
}: {
  id?: string;
  name: string;
  collection?: EditedCollection;
}) {
  const [DocumentDrawer, , { openDrawer }] = useDocumentDrawer({
    collectionSlug: collection,
    id,
  });

  return (
    <>
      <button type="button" onClick={openDrawer}>
        {name}
      </button>
      <DocumentDrawer />
    </>
  );
}

const payloadCreateProps = Object.fromEntries([["initialData", null]]);

const namesNoEditor = Object.fromEntries([["currentEditor", undefined]]);

function Editor({
  autosaved = false,
  canSave = true,
  collection = "pages",
  fields,
  id = DOC,
  dataId = id,
  isNew = false,
  isPublished = false,
  otherEditor,
  pageData = FIRST_PAGE_DATA,
  payloadOnly = false,
  summaryField,
  versionId,
  versionView,
}: EditorOptions) {
  const StudioEditView = EDIT_VIEWS[collection];

  const { document, initialState } = useMemo(() => {
    const values = Object.fromEntries(
      FIELDS[collection].map((name) => [name, isNew ? "" : `The ${name}`]),
    );

    const loaded = { ...values, ...pageData.values };

    return {
      document: {
        ...loaded,
        id: dataId,
        _status: "draft",
        site: SITE,
        slug: "about",
        tenant: TENANT,
        updatedAt: pageData.updatedAt ?? OPENED,
      },
      initialState:
        fields ??
        Object.fromEntries(
          Object.entries(loaded).map(([name, value]) => [
            name,
            {
              customComponents:
                name === "summary" && summaryField !== undefined
                  ? { Field: summaryField }
                  : undefined,
              initialValue: value,
              passesCondition: true,
              valid: true,
              value,
            },
          ]),
        ),
    };
  }, [collection, dataId, fields, isNew, pageData, summaryField]);

  const editView = payloadOnly ? (
    <DefaultEditView
      BeforeDocumentControls={<FormReader />}
      documentSubViewType="default"
      formState={{}}
      viewType="document"
    />
  ) : (
    <StudioEditView
      BeforeDocumentMeta={<FormReader />}
      documentSubViewType="default"
      formState={{}}
      otherEditor={otherEditor}
      viewType="document"
    />
  );

  return (
    <EntityVisibilityProvider
      visibleEntities={{
        collections: ["forms", "media", "pages", "navigation"],
        globals: [],
      }}
    >
      <EditDepthProvider>
        <DocumentInfoProvider
          id={isNew ? undefined : id}
          collectionSlug={collection}
          currentEditor={studioUser()}
          {...(formStateServer.editing && namesNoEditor)}
          docPermissions={ALL_ALLOWED}
          hasPublishedDoc={isPublished}
          hasPublishPermission
          hasSavePermission={canSave}
          {...(isNew ? payloadCreateProps : { initialData: document })}
          initialState={initialState}
          isEditing={!isNew}
          isLocked={false}
          lastUpdateTime={0}
          mostRecentVersionIsAutosaved={autosaved}
          redirectAfterDuplicate={!useDocumentDrawerContext().drawerSlug}
          unpublishedVersionCount={0}
          versionCount={1}
        >
          <LivePreviewProvider
            isLivePreviewEnabled={false}
            isLivePreviewing={false}
            isPreviewEnabled={false}
            url={undefined}
          >
            {versionId || versionView !== undefined ? (
              <PathnameContext.Provider value={window.location.pathname}>
                <VersionsLoadedSave />
                {versionView}
              </PathnameContext.Provider>
            ) : (
              editView
            )}
            <a href={LEAVE_LINK}>Another page</a>
          </LivePreviewProvider>
        </DocumentInfoProvider>
      </EditDepthProvider>
    </EntityVisibilityProvider>
  );
}

const documentCollection = z.enum(["forms", "navigation", "pages", "media"]);

const lockRequestSchema = z.object({
  id: z.string().optional(),
  collectionSlug: documentCollection,
  returnLockStatus: z.boolean().optional(),
  updateLastEdited: z.boolean().optional(),
});

function keepLock(args: unknown) {
  const { id, collectionSlug, returnLockStatus, updateLastEdited } =
    lockRequestSchema.parse(args);

  if (id && returnLockStatus) {
    formStateServer.editing?.checkForm(
      collectionSlug,
      id,
      updateLastEdited ?? false,
    );
  }
}

const documentRequestSchema = z.object({
  collectionSlug: documentCollection,
  docID: z.string().optional(),
  drawerSlug: z.string(),
});

const renderDocument = withOwnEditor(
  async ({ collectionSlug, docID }: z.infer<typeof documentRequestSchema>) => ({
    data: {},
    Document: (
      <Editor
        {...(docID && (await formStateServer.load?.(collectionSlug, docID)))}
        collection={collectionSlug}
        {...(formStateServer.drawerFields && {
          fields: formStateServer.drawerFields,
        })}
        id={docID}
        isNew={docID === undefined}
        summaryField={<PageLink id={DOC} name="Back to the first page" />}
      />
    ),
  }),
);

const serverFunction: ComponentProps<
  typeof RootProviders
>["serverFunction"] = async ({ args, name }) => {
  serverFunctions.push({ args, name });

  if (formStatePace.ms > 0) {
    await new Promise((resolve) => {
      setTimeout(resolve, formStatePace.ms);
    });
  }

  if (name === "render-document") {
    if (formStatePace.failNextDrawer) {
      formStatePace.failNextDrawer = false;
      throw new TypeError("Could not open the saved document");
    }

    return await renderDocument(documentRequestSchema.parse(args));
  }

  if (name !== "form-state") {
    return { items: [], page: 1, totalDocs: 0 };
  }

  if (formStateServer.editing) {
    keepLock(args);
  }

  if (formStateServer.answer) {
    return await formStateServer.answer(args);
  }

  const request = formStateRequestSchema.parse(args);

  return {
    state: Object.fromEntries(
      Object.entries(request.formState ?? {}).map(([path, sent]) => [
        path,
        fieldAnswer(path, sent, request),
      ]),
    ),
  };
};

export async function pass(ms: number) {
  const slice = ms > 60_000 ? 1000 : 250;

  for (let left = ms; left > 0; left -= slice) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(slice, left));
    });
  }
}

export async function openStudioEditor(options: EditorOptions = {}) {
  installStudioBrowser(() => Boolean(formStateServer.config));
  clock.savedAt = Date.parse(OPENED);
  serverFunctions.length = 0;
  modifiedSeen.length = 0;
  const versionsPath = options.versionView === undefined ? "" : "/versions";
  const search = options.search ? `?${options.search}` : "";
  window.history.replaceState(
    null,
    "",
    `/web-studio/collections/${options.collection ?? "pages"}/${options.isNew ? "create" : DOC}${options.versionId ? `/versions/${options.versionId}` : versionsPath}${search}`,
  );

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const studio = ({
    beside,
    isLeft = false,
    isTakenOut = false,
    ...shown
  }: EditorOptions) => {
    const editor = (
      <>
        {isTakenOut ? null : (
          <Activity mode={isLeft ? "hidden" : "visible"}>
            <Editor {...shown} />
          </Activity>
        )}
        {beside ? <Editor {...beside} /> : null}
      </>
    );

    return (
      <QueryClientProvider client={queryClient}>
        <RootProviders
          data={{
            clientConfig:
              formStateServer.config ??
              (formStateServer.editing ? clientConfig : unlockedClient),
            dateFNSKey: "en-US",
            dir: "ltr",
            fallbackLang: "en",
            highContrastMode: false,
            isEmbedded: false,
            isNavOpen: true,
            languageCode: "en",
            languageOptions: [],
            permissions: null,
            suppressHydrationWarning: false,
            theme: "light",
            themeSource: "default",
            translations: i18n.translations,
            user: studioUser(),
          }}
          RouterAdapter={Adapter}
          serverFunction={serverFunction}
        >
          {shown.payloadOnly ? (
            editor
          ) : (
            <WebStudioDocument
              scope={{
                userId: PERSON,
                tenantId: TENANT,
                assignmentId: "00000000-0000-4000-8000-0000000000a1",
                addressPrefix: "",
                sessionSignal: shown.sessionSignal,
              }}
              organization={{
                name: "Alpha Mission",
                canSwitch: false,
                missionControlHref: "/",
              }}
            >
              {shown.sessionSignal ? (
                <>
                  <AssignmentWatch />
                  <StaffIdleLimit
                    appName="Mission Control"
                    deadlines={sessionDeadlines()}
                    holdTypedWork
                  />
                </>
              ) : null}
              {editor}
            </WebStudioDocument>
          )}
        </RootProviders>
      </QueryClientProvider>
    );
  };

  const view = render(studio(options));
  let shown = options;

  const show = async (next: EditorOptions) => {
    shown = { ...shown, ...next };
    view.rerender(studio(shown));
    await pass(50);
  };

  await pass(500);

  return {
    ...view,
    arrives: (next: EditorOptions) => {
      shown = { ...shown, ...next };
      view.rerender(studio(shown));
    },
    leave: () => show({ isLeft: true }),
    leaveForGood: async () => {
      await show({ isLeft: true });
      await show({ isTakenOut: true });
    },
    pageDataArrives: (pageData: PageData) => show({ pageData }),
    returnTo: (pageData = shown.pageData) =>
      show({ isLeft: false, isTakenOut: false, pageData }),
  };
}

export function field(name: string): HTMLInputElement {
  const input = document.querySelector(`input[name="${name}"]`);

  if (!(input instanceof HTMLInputElement)) {
    throw new TypeError(`No ${name} field`);
  }

  return input;
}

export function type(name: string, value: string) {
  fireEvent.change(field(name), { target: { value } });
}

type StudioNetwork = ReturnType<typeof studioNetwork>;

export const savedTitles = ({ saves }: StudioNetwork) =>
  saves.map(({ body }) => body.title);

export async function typeUntilSaved({ saves }: StudioNetwork, title: string) {
  const before = saves.length;
  type("title", title);

  for (let waited = 0; waited < 4000; waited += 50) {
    await pass(50);

    if (saves.length > before) {
      break;
    }
  }

  await pass(50);
}

export function state() {
  const region = screen
    .getAllByRole("region", { name: "Document state", hidden: true })
    .at(0);

  if (!region) {
    throw new Error("No document state");
  }

  const read = (term: string) => {
    const group = within(region).getByText(term).parentElement;

    return [...(group?.querySelectorAll("dd") ?? [])].map(
      (definition) => definition.textContent,
    );
  };

  const badge = document.querySelector("header h1 + span");

  return { autosave: read("Autosave"), badge: badge?.textContent ?? "" };
}

export function asksBeforeUnload(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);

  return event.defaultPrevented;
}

export function toasts(): string[] {
  return [...document.querySelectorAll("[data-sonner-toast]")].map(
    (toast) => toast.textContent,
  );
}
