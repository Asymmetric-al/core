import "next/dist/server/node-environment-baseline";
import { DocumentScopeProvider } from "@asym/database/document-scope";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { renderToReadableStream } from "react-dom/server";
import { afterEach, beforeEach, expect, test } from "vitest";

import AccountClaimPage from "../../../../apps/donor/app/auth/claim/page";

import { portalRequest, USER, TENANT, ROW } from "./portal-request";

const scope = { userId: USER, tenantId: TENANT, assignmentId: ROW };
const portal = portalRequest();

async function renderClaim() {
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

function renderPage() {
  return portal.inPortal(renderClaim);
}

beforeEach(portal.begin);

afterEach(portal.end);

test("offers account switching when the entry site is missing", async () => {
  portal.state.entry = false;
  const { errors, markup } = await renderPage();
  expect(errors).toEqual([]);
  expect(markup).toContain("Switch account");
  expect(portal.seen.links).not.toHaveBeenCalled();
});

test("shows the scoped giving link after portal admission", async () => {
  portal.state.destination = null;
  const { errors, markup } = await renderPage();
  expect(errors).toEqual([]);
  expect(portal.seen.links).toHaveBeenCalledWith(scope);
  expect(markup).toContain('href="/selected/donor-dashboard"');
  expect(markup).toContain("Go to your giving");
  expect(errors.some(isRedirectError)).toBe(false);
});

test.each(["/auth/claim", "/no-access"])(
  "refuses the linked page when admission returns %s",
  async (path) => {
    portal.state.destination = path;
    const { errors, markup } = await renderPage();
    expect(portal.seen.links).toHaveBeenCalledWith(scope);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(Error);
    expect(errors[0]).toMatchObject({
      message: "NEXT_REDIRECT",
      digest: "NEXT_REDIRECT;replace;/no-access;307;",
    });
    expect(markup).not.toContain("Go to your giving");
  },
);
