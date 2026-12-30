// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { SCOPE_A, SCOPE_B } from "./assignment-watch-fixture";
import { renderDocumentScope } from "./scope-fixture";

const FIRST = "00000000-0000-4000-8000-0000000000c1";
const SECOND = "00000000-0000-4000-8000-0000000000c2";
const UPLOAD = "00000000-0000-4000-8000-0000000000b1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const NEXT = "00000000-0000-4000-8000-0000000000b3";
const STORE = "https://files.example.test/upload/one";
const API = "/api/admin/member-care";

async function visit(scope: typeof SCOPE_A) {
  vi.resetModules();
  await renderDocumentScope({ ...scope, addressPrefix: `/${scope.tenantId}` });

  const { useAddSealedCareFile } =
    await import("../../../../packages/database/hooks/sealed-care");

  const { QueryProvider } =
    await import("../../../../packages/database/providers");

  return (caseId: string) =>
    renderHook(() => useAddSealedCareFile(caseId), { wrapper: QueryProvider });
}

const letter = () =>
  new File(["%PDF-1.7 letter"], "Letter.pdf", { type: "application/pdf" });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

test("does not add a file if the document leaves its tenant during the upload", async () => {
  const open = await visit(SCOPE_A);
  const view = open(FIRST);
  const requests: string[] = [];

  vi.stubGlobal("fetch", (url: string) => {
    requests.push(url);

    if (url === STORE) {
      window.history.replaceState(null, "", `/${SCOPE_B.tenantId}`);

      return Promise.resolve(new Response(null));
    }

    return Promise.resolve(
      Response.json({ fileId: UPLOAD, uploadUrl: STORE, file_id: UPLOAD }),
    );
  });

  await act(async () => {
    await expect(view.result.current.mutateAsync(letter())).rejects.toThrow(
      "nothing was added",
    );
  });
  expect(requests).toEqual([`${API}/case-files`, STORE]);
});

test("recovers an unanswered upload only in its original case and tenant", async () => {
  const starts = [UPLOAD, OTHER, NEXT];
  const adds: [string | null, string, unknown][] = [];

  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url === STORE) {
      return new Response(null);
    }

    if (url === `${API}/case-files`) {
      return Response.json({
        fileId: starts.shift() ?? OTHER,
        uploadUrl: STORE,
      });
    }

    const tenant = new Headers(init.headers).get("x-asym-tenant");
    const body: unknown = await new Response(init.body).json();
    adds.push([tenant, url, body]);

    return Response.json({ error: "No answer" }, { status: 503 });
  });

  async function attempt(
    open: Awaited<ReturnType<typeof visit>>,
    caseId: string,
  ) {
    const view = open(caseId);
    await act(async () => {
      await expect(
        view.result.current.mutateAsync(letter()),
      ).rejects.toMatchObject({ status: 503 });
    });
    view.unmount();
  }

  const open = await visit(SCOPE_A);
  await attempt(open, FIRST);
  await attempt(open, SECOND);
  await attempt(open, FIRST);
  cleanup();
  await attempt(await visit(SCOPE_B), FIRST);

  const add = (tenant: string, id: string, fileId: string) => [
    tenant,
    `${API}/sealed-cases/${id}/files`,
    { fileId, fileName: "Letter.pdf" },
  ];

  expect(adds).toEqual([
    add(SCOPE_A.tenantId, FIRST, UPLOAD),
    add(SCOPE_A.tenantId, SECOND, OTHER),
    add(SCOPE_A.tenantId, FIRST, UPLOAD),
    add(SCOPE_B.tenantId, FIRST, NEXT),
  ]);
});
