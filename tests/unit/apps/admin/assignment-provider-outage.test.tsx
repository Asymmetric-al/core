import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chooseWebStudioOrganization } from "../../../../apps/admin/app/(auth)/web-studio/organization/actions";
import WebStudioOrganizationPage from "../../../../apps/admin/app/(auth)/web-studio/organization/page";
import { requireWebStudioAccess } from "../../../../apps/admin/src/cms/web-studio-access";
import {
  runForWebStudioDocument,
  WebStudioServerFunctionUnavailable,
} from "../../../../apps/admin/src/cms/web-studio-server-function";
import { loadOrganizationChoices } from "../../../../packages/api/src/auth/organization-choices";
import { resolveAsyncElement } from "../../helpers/resolve-async-element";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

const provider = vi.hoisted(() => ({
  getUser: vi.fn(),
  rpc: vi.fn(),
  setCookie: vi.fn(),
}));

beforeEach(() => stubSupabasePublicEnv("http://localhost:54321", "fixture"));

vi.mock("@supabase/ssr", async (original) => ({
  ...(await original()),
  createServerClient: () => ({
    auth: { getUser: provider.getUser },
    rpc: provider.rpc,
  }),
}));

vi.mock("@asym/database/supabase/server", () => ({
  readSessionSignal: async () => null,
}));

vi.mock("next/server", async (original) => ({
  ...(await original()),
  connection: async () => undefined,
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ host: "localhost:3030" }),
  cookies: async () => ({
    getAll: () => [],
    get: () => undefined,
    set: provider.setCookie,
  }),
}));

class RedirectError extends Error {
  readonly target: string;
  constructor(target: string) {
    super(target);
    this.name = "RedirectError";
    this.target = target;
  }
}

vi.mock("next/navigation", async (original) => ({
  ...(await original()),
  redirect: (to: string) => {
    throw new RedirectError(to);
  },
}));

const nextPage = "/web-studio/collections/pages?limit=10";
const chooserPath = "/web-studio/organization";

async function renderChooser(address: URL) {
  expect(address.pathname).toBe(chooserPath);

  const page = WebStudioOrganizationPage({
    searchParams: Promise.resolve(Object.fromEntries(address.searchParams)),
  });

  return renderToStaticMarkup(await resolveAsyncElement(page));
}

async function followOutageRedirect(request: Promise<unknown>) {
  const redirect = await request.catch((error: unknown) => {
    if (error instanceof RedirectError) {
      return error;
    }

    throw error;
  });

  if (!(redirect instanceof RedirectError)) {
    throw new TypeError("Expected an outage redirect");
  }

  const address = new URL(redirect.target, "http://localhost:3030");
  expect(address.searchParams.get("next")).toBe(nextPage);
  await expect(renderChooser(address)).resolves.toContain(
    "Your organizations didn’t load",
  );
}

describe("assignment callers during a persistent provider outage", () => {
  beforeEach(() => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("E2E_AUTH_BYPASS", "0");
    provider.getUser.mockResolvedValue({
      data: { user: null },
      error: new AuthRetryableFetchError("unavailable", 503),
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("renders the Web Studio chooser's reload alert", async () => {
    const html = await renderChooser(
      new URL(chooserPath, "http://localhost:3030"),
    );

    expect(html).toContain("Your organizations didn’t load");
    expect(html).toContain("Reload the page to try again.");
    expect(provider.rpc).not.toHaveBeenCalled();
    expect(provider.setCookie).not.toHaveBeenCalled();
  });

  it("returns the organization chooser's retry link with the original next address", async () => {
    const choices = await loadOrganizationChoices({
      roleClass: "staff",
      next: "/care?tab=open",
    });

    expect(choices).toEqual({
      kind: "unavailable",
      retryHref: "/choose-organization?next=%2Fcare%3Ftab%3Dopen",
    });
    expect(provider.rpc).not.toHaveBeenCalled();
    expect(provider.setCookie).not.toHaveBeenCalled();
  });

  it("ends a selection action at the reload alert on the next request", async () => {
    const form = new FormData();
    form.set("next", nextPage);
    await followOutageRedirect(chooseWebStudioOrganization(form));
    expect(provider.getUser).toHaveBeenCalledTimes(2);
    expect(provider.rpc).not.toHaveBeenCalled();
    expect(provider.setCookie).not.toHaveBeenCalled();
  });

  it("ends a gated render at the reload alert on the next request", async () => {
    await followOutageRedirect(requireWebStudioAccess(nextPage));
    expect(provider.getUser).toHaveBeenCalledTimes(2);
    expect(provider.rpc).not.toHaveBeenCalled();
    expect(provider.setCookie).not.toHaveBeenCalled();
  });

  it("reports the server function as unavailable before running its Payload handler", async () => {
    const handler = vi.fn(async () => "saved");
    await expect(runForWebStudioDocument(handler)).rejects.toBeInstanceOf(
      WebStudioServerFunctionUnavailable,
    );
    expect(provider.getUser).toHaveBeenCalledOnce();
    expect(handler).not.toHaveBeenCalled();
    expect(provider.rpc).not.toHaveBeenCalled();
    expect(provider.setCookie).not.toHaveBeenCalled();
  });
});
