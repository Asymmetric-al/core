import { isUnswitchedDonorAddress } from "@asym/auth/core-names";
import { lookUpDonorAccountName } from "@asym/auth/donor-account-name";
import {
  admitFromFront,
  asStampedRequest,
  carriesFrontStamp,
} from "@asym/auth/front";
import {
  isOperationsAddress,
  operationsNamesFromEnv,
} from "@asym/auth/operator-area";
import {
  isCoreFrontOrigin,
  isOrganizationNameRequest,
  requestHost,
} from "@asym/auth/organization-name";
import {
  admitPublicRequest,
  isPublicReleaseAdmissionOn,
} from "@asym/auth/release-admission";
import { sameOriginReport } from "@asym/auth/request-headers";
import { lookUpVerifiedName } from "@asym/auth/verified-name";
import {
  APP_BASE_PATHS,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";
import { z } from "zod";

import type { AppSurface } from "@asym/database/app-base-path";
import type { NextRequest } from "next/server";

export const ERROR_TUNNEL_MAX_BYTES = 2 * 1024 * 1024;

const FORWARD_TIMEOUT_MS = 10_000;
const PASSED_ON_HEADERS = ["retry-after", "x-sentry-rate-limits"] as const;
const NEWLINE = 0x0a;

type Dsn = {
  protocol: string;
  publicKey: string;
  host: string;
  path: string;
  projectId: string;
};

type Handler = (request: NextRequest) => Promise<Response>;

type Bytes = Uint8Array<ArrayBuffer>;

function answer(status: number, headers: Record<string, string> = {}) {
  return new Response(null, {
    status,
    headers: { "cache-control": "no-store", ...headers },
  });
}

const envelopeHeaderSchema = z.record(z.string(), z.json());

interface EnvelopeHeader {
  dsn?: string;
}

function parseDsn(value: string | undefined): Dsn | null {
  if (value === undefined) {
    return null;
  }

  let url: URL;

  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return null;
  }

  if (!url.username || url.search || url.hash) {
    return null;
  }

  const segments = url.pathname.split("/").slice(1);
  const projectId = segments.pop() ?? "";

  if (!/^\d+$/.test(projectId) || segments.includes("")) {
    return null;
  }

  return {
    protocol: url.protocol,
    publicKey: url.username,
    host: url.host,
    path: segments.map((segment) => `/${segment}`).join(""),
    projectId,
  };
}

function sameDsn(a: Dsn, b: Dsn): boolean {
  return (
    a.protocol === b.protocol &&
    a.publicKey === b.publicKey &&
    a.host === b.host &&
    a.path === b.path &&
    a.projectId === b.projectId
  );
}

function envelopeEndpoint(dsn: Dsn): string {
  return `${dsn.protocol}//${dsn.host}${dsn.path}/api/${dsn.projectId}/envelope/?sentry_version=7&sentry_key=${encodeURIComponent(dsn.publicKey)}`;
}

async function readBounded(request: Request): Promise<Bytes | null> {
  const declared = request.headers.get("content-length");

  if (declared !== null && !(Number(declared) <= ERROR_TUNNEL_MAX_BYTES)) {
    return null;
  }

  if (!request.body) {
    return new Uint8Array(0);
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    size += value.byteLength;

    if (size > ERROR_TUNNEL_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);

      return null;
    }

    chunks.push(value);
  }

  const bytes = new Uint8Array(size);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes;
}

function envelopeHeader(body: Uint8Array): EnvelopeHeader | null {
  const end = body.indexOf(NEWLINE);

  const line = new TextDecoder().decode(
    end === -1 ? body : body.subarray(0, end),
  );

  try {
    const parsed = envelopeHeaderSchema.safeParse(JSON.parse(line));

    if (!parsed.success) {
      return null;
    }

    const dsn = z.string().safeParse(parsed.data.dsn);

    return dsn.success ? { dsn: dsn.data } : {};
  } catch {
    return null;
  }
}

async function websiteNameAdmitted(request: NextRequest): Promise<boolean> {
  const host = requestHost(request);

  if (!host) {
    return false;
  }

  if (isPublicReleaseAdmissionOn()) {
    return (await admitPublicRequest(host, null)).kind === "admitted";
  }

  return (await lookUpVerifiedName(host, "website")).kind === "admitted";
}

async function donorNameAdmitted(request: NextRequest): Promise<boolean> {
  if (isUnswitchedDonorAddress(requestHost(request))) {
    return false;
  }

  if (isOrganizationNameRequest(request, process.env)) {
    return await websiteNameAdmitted(request);
  }

  const { kind } = await lookUpDonorAccountName(requestHost(request));

  return kind === "none" || kind === "named";
}

function onOrigin(request: Request, origin: string): Request {
  const { pathname, search } = new URL(request.url);

  return new Request(new URL(`${pathname}${search}`, origin), {
    method: request.method,
    headers: request.headers,
  });
}

async function fromOwnPage(
  request: NextRequest,
  app: AppSurface,
): Promise<boolean> {
  if (app === "donor") {
    return sameOriginReport(request) && (await donorNameAdmitted(request));
  }

  if (!isServeUnderPathsEnabled()) {
    return sameOriginReport(request);
  }

  if (!carriesFrontStamp(request)) {
    return (
      app === "admin" &&
      isOperationsAddress(
        request.headers,
        operationsNamesFromEnv(process.env),
      ) &&
      sameOriginReport(request)
    );
  }

  const admission = await admitFromFront(request, {
    prefix: APP_BASE_PATHS[app],
    key: process.env.FRONT_STAMP_KEY,
    previousKey: process.env.FRONT_STAMP_KEY_PREVIOUS,
    exempt: [],
  });

  return (
    admission.kind === "stamped" &&
    isCoreFrontOrigin(admission.origin, process.env) &&
    sameOriginReport(
      onOrigin(
        asStampedRequest(request, admission.origin, admission.visitor),
        admission.origin,
      ),
    )
  );
}

function passedOn(upstream: Response) {
  const headers: Record<string, string> = {};

  for (const name of PASSED_ON_HEADERS) {
    const value = upstream.headers.get(name);

    if (value !== null) {
      headers[name] = value;
    }
  }

  return headers;
}

async function forward(dsn: Dsn, body: Bytes): Promise<Response> {
  let upstream: Response;

  try {
    upstream = await fetch(envelopeEndpoint(dsn), {
      method: "POST",
      headers: { "content-type": "application/x-sentry-envelope" },
      body,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
    });
  } catch {
    return answer(502);
  }

  await upstream.body?.cancel().catch(() => undefined);

  if (upstream.ok) {
    return answer(200, passedOn(upstream));
  }

  if (upstream.status === 429) {
    return answer(429, passedOn(upstream));
  }

  return answer(502);
}

export function createErrorTunnel(app: AppSurface) {
  const handle: Handler = async (request) => {
    if (request.method !== "POST") {
      return answer(405, { allow: "POST" });
    }

    const configured = parseDsn(process.env.NEXT_PUBLIC_SENTRY_DSN);

    if (!configured) {
      return answer(404);
    }

    if (!(await fromOwnPage(request, app))) {
      return answer(403);
    }

    let body: Bytes | null;

    try {
      body = await readBounded(request);
    } catch {
      return answer(400);
    }

    if (body === null) {
      return answer(413);
    }

    const header = envelopeHeader(body);

    if (header === null) {
      return answer(400);
    }

    const dsn = parseDsn(header.dsn);

    if (!dsn || !sameDsn(dsn, configured)) {
      return answer(403);
    }

    return await forward(configured, body);
  };

  return {
    DELETE: handle,
    GET: handle,
    HEAD: handle,
    OPTIONS: handle,
    PATCH: handle,
    POST: handle,
    PUT: handle,
  };
}
