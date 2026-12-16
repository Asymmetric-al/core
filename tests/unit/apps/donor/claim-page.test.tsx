import { DocumentScopeProvider } from "@asym/database/document-scope";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { renderToReadableStream } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";

import AccountClaimPage from "../../../../apps/donor/app/auth/claim/page";

const scope = {
  userId: "giver",
  tenantId: "organization",
  assignmentId: "donor-assignment",
  addressPrefix: "",
  sessionSignal: undefined,
};

const h = vi.hoisted(() => ({
  state: vi.fn(),
  auth: vi.fn(),
  destination: vi.fn(),
}));

vi.mock("@asym/api/auth/account-claim", () => ({
  readClaimPageState: h.state,
}));

vi.mock("@asym/api/auth/donor-portal-admission", () => ({
  donorPortalLinkRedirect: h.destination,
}));

vi.mock("@asym/auth/context", () => ({ getAuthContext: h.auth }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Claim rendering has no Next request store, so the missing-site case supplies empty headers.
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The streamed claim page awaits connection(), which requires a live Next request.
vi.mock("next/server", () => ({ connection: async () => undefined }));

async function renderPage() {
  const errors: unknown[] = [];

  const stream = await renderToReadableStream(
    <DocumentScopeProvider scope={{ ...scope, addressPrefix: "/selected" }}>
      <AccountClaimPage />
    </DocumentScopeProvider>,
    {
      onError: (error) => {
        errors.push(error);
      },
    },
  );

  await stream.allReady;
  const markup = await new Response(stream).text();

  return { errors, markup };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.state.mockResolvedValue("linked");
  h.auth.mockResolvedValue({
    isAuthenticated: true,
    userId: "giver",
    tenantId: scope.tenantId,
    assignment: {
      tenantId: scope.tenantId,
      assignmentId: scope.assignmentId,
      membershipRole: "donor",
    },
  });
});

test("offers account switching when the entry site is missing", async () => {
  h.state.mockResolvedValue("no_site");
  const { errors, markup } = await renderPage();
  expect(errors).toEqual([]);
  expect(markup).toContain("Switch account");
  expect(h.destination).not.toHaveBeenCalled();
});

test("shows the scoped giving link after portal admission", async () => {
  h.destination.mockResolvedValue(null);
  const { errors, markup } = await renderPage();
  expect(errors).toEqual([]);
  expect(h.destination).toHaveBeenCalledWith(scope);
  expect(markup).toContain('href="/selected/donor-dashboard"');
  expect(markup).toContain("Go to your giving");
  expect(errors.some(isRedirectError)).toBe(false);
});

test.each(["/auth/claim", "/no-access"])(
  "refuses the linked page when admission returns %s",
  async (path) => {
    h.destination.mockResolvedValue(path);
    const { errors, markup } = await renderPage();
    expect(h.destination).toHaveBeenCalledWith(scope);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(Error);
    expect(errors[0]).toMatchObject({
      message: "NEXT_REDIRECT",
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
    expect(markup).not.toContain("Go to your giving");
  },
);
