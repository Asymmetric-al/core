import { z } from "zod";
import { isJsonBodyRecord } from "../../../../apps/admin/lib/value-guards";
import type { PayloadDocument } from "../../../../apps/admin/src/cms/ports/payload-doc-schema";
import type { StaffSubrole } from "@asym/database/types";
import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { vi } from "vitest";

import { runCmsRequest } from "../../../fixtures/cms-request";
import { ADMIN_URL } from "../issue-2674/harness";

export { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

export const ORIGIN = "https://admin.example.org";

export type Doc = PayloadDocument;

export type Person = {
  selectedWebsite?: string;
  id: string;
  collection: "principal-links";
  tenantId: string;
  assignmentId: string;
  staffRole: StaffSubrole | null;
  isTenantAdmin: boolean;
};

type CmsMethod =
  keyof typeof import("../../../../apps/admin/app/(payload)/web-studio/api/[...slug]/route");

export function withRole(url: string, role: string) {
  const parsed = new URL(url);
  parsed.searchParams.set("options", `-c role=${role}`);
  parsed.search = [...parsed.searchParams]
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key)}=${encodeURIComponent(value)}`,
    )
    .join("&");

  return parsed.toString();
}

export type CmsStack = Awaited<ReturnType<typeof bootCmsStack>>;

export async function bootCmsStack(databaseUrl = ADMIN_URL, key = "default") {
  vi.stubEnv("PAYLOAD_DATABASE_URI", withRole(databaseUrl, "cms_runtime"));
  vi.stubEnv("PAYLOAD_DISABLE_SCHEMA_PUSH", "1");
  vi.stubEnv("RESEND_API_KEY", undefined);
  vi.stubEnv("E2E_AUTH_BYPASS", "true");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "example-anon-key");
  vi.stubEnv(
    "PAYLOAD_SECRET",
    process.env.PAYLOAD_SECRET || "realstack-payload-secret",
  );

  const payloadModule =
    await import("../../../../apps/admin/node_modules/payload/dist/index.js");

  const { default: config } =
    await import("../../../../apps/admin/payload.config");

  const payload = await payloadModule.getPayload({
    config,
    key,
    importMap: {},
  });

  const service = {
    ...(await import("../../../../apps/admin/src/cms/ports/service-port")),
    ...(await import("../../../../apps/admin/src/cms/ports/fixture-port")),
  };

  const actor = await import("../../../../apps/admin/src/cms/ports/actor-port");

  const rest: Record<
    CmsMethod,
    (
      request: Request,
      args: { params: Promise<{ slug: string[] }> },
    ) => Promise<Response>
  > =
    await import("../../../../apps/admin/app/(payload)/web-studio/api/[...slug]/route");

  const e2e = await import("../../../../packages/auth/e2e-auth");

  const { webStudioTenantCookie } =
    await import("../../../../apps/admin/src/cms/web-studio-tenant-cookie");

  const owner = new Client({
    connectionString: withRole(databaseUrl, "cms_owner"),
  });

  await owner.connect();
  const admin = new Client({ connectionString: databaseUrl });
  await admin.connect();

  const created: [string, string][] = [];

  const person = async (
    tenantId: string,
    staffRole: StaffSubrole | null = "development",
  ): Promise<Person> => {
    const id = randomUUID();
    await service.ensurePrincipalLink(payload, {
      userId: id,
      email: `${id}@example.org`,
    });

    return {
      id,
      collection: "principal-links",
      tenantId,
      assignmentId: randomUUID(),
      staffRole,
      isTenantAdmin: false,
    };
  };

  const site = async (tenantId: string, siteId = randomUUID()) => {
    const doc = await service.createSitePresentation(payload, {
      siteId,
      tenantId,
    });

    created.push(["site-presentations", doc.id]);

    return doc;
  };

  const media = async (tenantId: string, id = randomUUID(), alt = "Alt") => {
    const doc = await service.registerMediaRecord(payload, {
      id,
      tenantId,
      alt,
    });

    created.push(["media", doc.id]);

    return doc;
  };

  const page = async (
    tenantId: string,
    siteId: string,
    data: JsonBodyObject = {},
  ) => {
    const doc = await service.serviceCreate(payload, {
      collection: "pages",
      data: {
        tenant: tenantId,
        site: siteId,
        title: `Page ${randomUUID().slice(0, 8)}`,
        slug: `page-${randomUUID().slice(0, 8)}`,
        ...data,
      },
      draft: true,
    });

    created.push(["pages", doc.id]);

    return doc;
  };

  const navigation = async (
    tenantId: string,
    siteId: string,
    items: JsonBodyObject[] = [{ label: "Out", href: "https://x.test/a" }],
  ) => {
    const doc = await service.serviceCreate(payload, {
      collection: "navigation",
      data: { tenant: tenantId, site: siteId, label: "Menu", items },
    });

    created.push(["navigation", doc.id]);

    return doc;
  };

  const reqFor = (user: Person | null, headers = new Headers()) =>
    payloadModule.createPayloadRequest({
      payload,
      req: { headers, user },
    });

  const sendAs = async (
    surface: "studio" | "provider",
    user: Person,
    method: CmsMethod,
    path: string,
    body?: unknown,
    options: {
      tenantHeader?: string;
      selectedWebsite?: string;
      signedIn?: boolean;
      asDonor?: boolean;
      extraCookie?: string;
      headers?: Record<string, string>;
    } = {},
  ) => {
    const identity = await e2e.createE2EAuthCookieValue({
      userId: user.id,
      role: options.asDonor ? "donor" : "staff",
      tenantId: user.tenantId,
      memberships: [
        {
          id: user.assignmentId,
          tenantId: user.tenantId,
          role: options.asDonor ? "donor" : "staff",
          staffRole: options.asDonor ? null : (user.staffRole ?? null),
          isTenantAdmin: user.isTenantAdmin,
        },
      ],
    });

    const selectedWebsite = options.selectedWebsite ?? user.selectedWebsite;

    const selection = await webStudioTenantCookie({
      tenantId: user.tenantId,
      assignmentId: user.assignmentId,
      ...(selectedWebsite === undefined
        ? undefined
        : { siteId: selectedWebsite }),
    });

    const cookies = [`${selection.name}=${selection.value}`];

    if (options.extraCookie) {
      cookies.push(options.extraCookie);
    }

    if (options.signedIn !== false) {
      cookies.unshift(
        ...e2e
          .e2eAuthCookieNamesToRead(null)
          .map((name) => `${name}=${identity}`),
      );
    }

    const request = new Request(`${ORIGIN}${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        host: new URL(ORIGIN).host,
        cookie: cookies.join("; "),
        "x-asym-tenant": options.tenantHeader ?? user.tenantId,
        "x-asym-assignment": user.assignmentId,
        ...(selectedWebsite === undefined
          ? undefined
          : { "x-asym-web-studio-site": selectedWebsite }),
        "content-type": "application/json",
        ...options.headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const slug = new URL(request.url).pathname
      .replace(/^\/web-studio\/api\//, "")
      .split("/")
      .filter(Boolean);

    const { response, close } = await runCmsRequest(request, () =>
      surface === "provider"
        ? payloadModule.handleEndpoints({ config, request })
        : rest[method](request, { params: Promise.resolve({ slug }) }),
    );

    const text = await response.text();
    await close();
    let json: JsonBodyObject | null = null;

    try {
      const parsed: unknown = JSON.parse(text);

      json = isJsonBodyRecord(parsed) ? parsed : null;
    } catch {
      json = null;
    }

    return {
      status: response.status,
      json,
      ...(!response.ok &&
      response.headers.get("x-asym-web-studio-receipt-checked") === "1"
        ? { receiptChecked: true }
        : undefined),
      acknowledgedAt: response.headers.get("x-asym-web-studio-acknowledged-at"),
      refusal: response.headers.get("x-asym-web-studio-refusal"),
    };
  };

  const settle = async <T>(attempt: Promise<T>) => {
    try {
      return { ok: true as const, value: await attempt };
    } catch (error) {
      const value = z
        .looseObject({
          name: z.string().optional(),
          status: z.number().optional(),
          data: z
            .looseObject({
              errors: z
                .array(z.looseObject({ path: z.string().optional() }))
                .optional(),
            })
            .nullish(),
          message: z.string().optional(),
        })
        .parse(error);

      return {
        ok: false as const,
        name: value.name ?? "Error",
        status: value.status,
        paths: (value.data?.errors ?? []).map((item) => item.path),
        message: value.message ?? "",
      };
    }
  };

  const cleanup = async () => {
    for (const collection of [
      "navigation",
      "page-orders",
      "pages",
      "forms",
      "media",
      "site-presentations",
    ]) {
      for (const [slug, id] of created.filter(([c]) => c === collection)) {
        await service
          .serviceDelete(payload, { collection: slug, id })
          .catch(() => undefined);
      }
    }

    await payload.destroy().catch(() => undefined);
    await owner.end().catch(() => undefined);
    await admin.end().catch(() => undefined);
    vi.unstubAllEnvs();
  };

  return {
    payload,
    service,
    actor,
    owner,
    admin,
    person,
    site,
    media,
    page,
    navigation,
    reqFor,
    restAs: sendAs.bind(null, "studio"),
    providerRestAs: sendAs.bind(null, "provider"),
    settle,
    created,
    cleanup,
  };
}

export const lexical = (children: unknown[]) => ({
  root: {
    type: "root",
    children: [
      {
        type: "paragraph",
        children,
        direction: null,
        format: "",
        indent: 0,
        textFormat: 0,
        textStyle: "",
        version: 1,
      },
    ],
    direction: null,
    format: "",
    indent: 0,
    version: 1,
  },
});

export const textNode = (text: string) => ({
  type: "text",
  detail: 0,
  format: 0,
  mode: "normal",
  style: "",
  text,
  version: 1,
});

export const relationshipNode = (relationTo: string, value: string) => ({
  type: "relationship",
  format: "",
  relationTo,
  value,
  version: 2,
});

export const uploadNode = (relationTo: string, value: string) => ({
  type: "upload",
  format: "",
  id: randomUUID().replaceAll("-", "").slice(0, 24),
  relationTo,
  value,
  fields: null,
  version: 3,
});

const linkNode = (fields: JsonBodyObject) => ({
  type: "link",
  children: [textNode("link")],
  direction: null,
  format: "",
  indent: 0,
  version: 3,
  id: randomUUID().replaceAll("-", "").slice(0, 24),
  fields: { newTab: false, ...fields },
});

export const internalLink = (relationTo: string, value: string) =>
  linkNode({ linkType: "internal", doc: { relationTo, value } });

export const typedLink = (url: string) => linkNode({ linkType: "custom", url });
