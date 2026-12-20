// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

const signalOf = (person: string) => `session-of-${person}`;

/**
 * Last read of the first release, L1: Web Studio's document fetch decides
 * once per call. Asked "retired?" and then "which scope?" in two reads, a
 * session that changed between them sent Payload's REST call with no claims.
 */

declare const jsdom: {
  cookieJar: { setCookieSync: (cookie: string, url: string) => void };
};

const reads: string[] = [];

const PERSON_A = "00000000-0000-4000-8000-0000000000c1";
const PERSON_B = "00000000-0000-4000-8000-0000000000c2";

const SCOPE = {
  userId: PERSON_A,
  tenantId: "00000000-0000-0000-0000-000000000002",
  assignmentId: "00000000-0000-4000-8000-0000000000b1",
  addressPrefix: "",
};

const sent: Headers[] = [];

const underlyingFetch = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(
      new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      ),
    );

    return new Response("{}", { status: 200 });
  },
);

beforeAll(() => {
  window.history.replaceState(null, "", "/web-studio/collections/pages");
  vi.stubGlobal("fetch", underlyingFetch);
  jsdom.cookieJar.setCookieSync(
    `asym-session=${signalOf(PERSON_A)}; path=/`,
    document.URL,
  );
  const cookies = document.cookie;
  vi.spyOn(document, "cookie", "get").mockImplementation(() => {
    const signal = reads.shift();

    return signal === undefined ? cookies : `asym-session=${signal}`;
  });
  window.sessionStorage.clear();
});

afterAll(() => {
  cleanup();
  vi.restoreAllMocks();
  jsdom.cookieJar.setCookieSync(
    "asym-session=; max-age=0; path=/",
    document.URL,
  );
  vi.unstubAllGlobals();
});

test("a session that changes between two cookie reads never sends a REST call without the document's claims (D-18, AL-2671 N6 PR 1: the reads are of the tab signal)", async () => {
  const { WebStudioDocument } =
    await import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document");

  render(
    <WebStudioDocument
      scope={SCOPE}
      organization={{
        name: "Bravo Mission",
        canSwitch: true,
        missionControlHref: "/00000000-0000-0000-0000-000000000002",
      }}
    >
      <p>pages</p>
    </WebStudioDocument>,
  );

  reads.push(
    signalOf(PERSON_A),
    signalOf(PERSON_B),
    signalOf(PERSON_B),
    signalOf(PERSON_B),
  );
  await window.fetch("/web-studio/api/pages/7?draft=true", {
    method: "PATCH",
    body: "{}",
  });

  expect(underlyingFetch).toHaveBeenCalledExactlyOnceWith(
    "/web-studio/api/pages/7?draft=true",
    expect.objectContaining({ method: "PATCH", body: "{}" }),
  );
  expect(reads).toHaveLength(3);

  for (const headers of sent) {
    expect(headers.get("x-asym-assignment")).toBe(SCOPE.assignmentId);
    expect(headers.get("x-asym-tenant")).toBe(SCOPE.tenantId);
  }
});
