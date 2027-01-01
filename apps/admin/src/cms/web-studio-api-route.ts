import {
  readNameTenantState,
  requestOrigin,
  STUDIO_ORIGIN_REFUSAL,
} from "@asym/auth/request-headers";
import { isServeUnderPathsEnabled } from "@asym/database/app-base-path";
import { budgetLimit, withinBudget } from "@asym/lib/cms/capacity-profile";

import { finishPageSaves } from "./after-page-save";
import { createWebStudioCallerResolver } from "./auth/supabase-strategy";
import type {
  WebStudioCaller,
  WebStudioCallerInput,
} from "./auth/supabase-strategy";
import {
  webStudioRefusalResponse,
  webStudioUnavailableResponse,
} from "./auth/web-studio-refusal";
import { offeredOperation, refusalLabel } from "./web-studio-operations";

type RouteHandler<Args> = (request: Request, args: Args) => Promise<Response>;

type ResolveCaller = (input: WebStudioCallerInput) => Promise<WebStudioCaller>;

export function claimedCallsOnly<Args>(
  handler: RouteHandler<Args>,
  resolveCaller: ResolveCaller = createWebStudioCallerResolver(),
): RouteHandler<Args> {
  return async (request, args) => {
    if (!isServeUnderPathsEnabled()) {
      return await handler(request, args);
    }

    const caller = await resolveCaller({
      headers: request.headers,
      request: { method: request.method, url: request.url },
    });

    if (
      caller.kind === "allow" &&
      (caller.generation.kind === "valid" ||
        readNameTenantState(request.headers).kind === "off")
    ) {
      return await handler(request, args);
    }

    if (caller.kind === "unavailable") {
      return webStudioUnavailableResponse();
    }

    return webStudioRefusalResponse(
      caller.kind === "refuse" && caller.refusal
        ? caller.refusal
        : "no_selection",
    );
  };
}

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const CROSS_ORIGIN_WRITE_MESSAGE = STUDIO_ORIGIN_REFUSAL;

export const OVERRIDE_LOCK_WRITE_MESSAGE =
  "Web Studio does not accept overrideLock on REST writes.";

function originOf(value: string | null): string | null {
  if (!value || value === "null") {
    return null;
  }

  try {
    const { origin } = new URL(value);

    // An opaque origin (a `data:` or sandboxed document) serializes as the
    // string "null": no origin at all (council on the joined release, JC7).
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

/** A local server answers to both loopback names: same protocol and port counts as one origin. */
function isSameOrigin(
  expectedOrigin: string,
  candidate: string | null,
): boolean {
  if (!candidate) {
    return false;
  }

  if (candidate === expectedOrigin) {
    return true;
  }

  const a = new URL(expectedOrigin);
  const b = new URL(candidate);

  return (
    a.protocol === b.protocol &&
    a.port === b.port &&
    LOOPBACK_HOSTS.has(a.hostname) &&
    LOOPBACK_HOSTS.has(b.hostname)
  );
}

export function isSameOriginWrite(request: Request): boolean {
  const expectedOrigin = requestOrigin(request);

  if (!expectedOrigin) {
    return false;
  }

  const origin = request.headers.get("origin");

  if (origin !== null) {
    return isSameOrigin(expectedOrigin, originOf(origin));
  }

  const site = request.headers.get("sec-fetch-site");

  if (site !== null) {
    return site === "same-origin";
  }

  return isSameOrigin(expectedOrigin, originOf(request.headers.get("referer")));
}

function hasDisallowedOverrideLockQuery(request: Request): boolean {
  let searchParams: URLSearchParams;

  try {
    searchParams = new URL(request.url).searchParams;
  } catch {
    return true;
  }

  let allowedMatches = 0;

  for (const [key, value] of searchParams.entries()) {
    if (value.includes("overrideLock")) {
      return true;
    }

    if (key.includes("overrideLock")) {
      if (key !== "overrideLock" || value !== "false") {
        return true;
      }

      allowedMatches += 1;

      if (allowedMatches > 1) {
        return true;
      }
    }
  }

  return false;
}

/** Wraps one of Payload's route handlers: a cross-origin write never reaches it. */
export function sameOriginWrites<Args>(
  handler: RouteHandler<Args>,
): RouteHandler<Args> {
  return async (request, args) => {
    if (WRITE_METHODS.has(request.method.toUpperCase())) {
      if (!isSameOriginWrite(request)) {
        return Response.json(
          { errors: [{ message: CROSS_ORIGIN_WRITE_MESSAGE }] },
          { status: 403, headers: { "cache-control": "no-store" } },
        );
      }

      if (hasDisallowedOverrideLockQuery(request)) {
        return Response.json(
          { errors: [{ message: OVERRIDE_LOCK_WRITE_MESSAGE }] },
          { status: 403, headers: { "cache-control": "no-store" } },
        );
      }
    }

    return await finishPageSaves(() => handler(request, args));
  };
}

const LIST_PATH = /\/web-studio\/api\/[^/]+(?:\/versions)?\/?$/;

const LIST_LIMIT_MESSAGE = `Ask for up to ${budgetLimit("studio.listRows")} items at a time.`;

function isReadSentAsPost(request: Request): boolean {
  return (
    request.method === "POST" &&
    (request.headers.get("X-Payload-HTTP-Method-Override") === "GET" ||
      request.headers.get("X-HTTP-Method-Override") === "GET")
  );
}

function valuesOf(search: URLSearchParams, name: string): string[] | null {
  const keys = [...new Set(search.keys())].filter(
    (key) => key.split(/[[\]]/).find(Boolean) === name,
  );

  return keys.some((key) => key !== name) || search.getAll(name).length > 1
    ? null
    : search.getAll(name);
}

function isBoundedList(address: string): boolean {
  const { pathname, searchParams } = new URL(address);

  if (!LIST_PATH.test(pathname)) {
    return true;
  }

  const limits = valuesOf(searchParams, "limit");
  const pagination = valuesOf(searchParams, "pagination");

  if (!limits || !pagination) {
    return false;
  }

  const [limit] = limits;

  if (limit === undefined) {
    return pagination.length === 0 || pagination[0] === "true";
  }

  return (
    /^[1-9]\d*$/.test(limit) &&
    withinBudget("studio.listRows", Number(limit)).ok
  );
}

const ID_FILTER = /^where(?:\[and\]\[\d+\])*\[id\]\[in\](?:\[\d*\])?$/;

function lowerReadById(address: string): string | null {
  const url = new URL(address);

  const namesIds = [...url.searchParams].some(
    ([name, value]) => ID_FILTER.test(name) && value !== "",
  );

  url.searchParams.set("limit", String(budgetLimit("studio.listRows")));

  return namesIds && isBoundedList(url.href) ? url.href : null;
}

async function readOf(request: Request): Promise<Request | null> {
  if (request.method === "GET") {
    return request;
  }

  if (!isReadSentAsPost(request)) {
    return null;
  }

  const url = new URL(request.url);

  for (const [name, value] of new URLSearchParams(await request.text())) {
    url.searchParams.append(name, value);
  }

  return new Request(url, { headers: request.headers, signal: request.signal });
}

export function boundedLists<Args>(
  handler: RouteHandler<Args>,
): RouteHandler<Args> {
  return async (request, args) => {
    const read = await readOf(request);

    if (!read || isBoundedList(read.url)) {
      return await handler(read ?? request, args);
    }

    const lowered = lowerReadById(read.url);

    if (lowered) {
      return await handler(
        new Request(lowered, { headers: read.headers, signal: read.signal }),
        args,
      );
    }

    return Response.json(
      { errors: [{ message: LIST_LIMIT_MESSAGE }] },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  };
}

type StudioRoute = RouteHandler<{ params: Promise<{ slug?: string[] }> }>;

export function webStudioRoute(handler: StudioRoute): StudioRoute {
  return claimedCallsOnly(
    sameOriginWrites(async (request, args) => {
      const { slug } = await args.params;

      if (!slug || !offeredOperation(request, slug)) {
        const label = refusalLabel(request.method, slug ?? []);
        console.warn(`[web-studio] refused ${label} 404`);

        return Response.json(
          { message: "Route not found" },
          { status: 404, headers: { "cache-control": "no-store" } },
        );
      }

      return await handler(request, args);
    }),
  );
}
