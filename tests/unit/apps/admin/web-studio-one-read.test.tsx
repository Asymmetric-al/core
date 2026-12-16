// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

const signalOf = (person: string) => `session-of-${person}`;

/**
 * Last read of the first release, L1: Web Studio's document fetch decides
 * once per call. Asked "retired?" and then "which scope?" in two reads, a
 * session that changed between them sent Payload's REST call with no claims.
 */

const reads = vi.hoisted(() => ({
  queue: [] as (string | null | undefined)[],
}));

vi.mock(
  "../../../../packages/database/document-session",
  async (importOriginal) => {
    const real =
      await importOriginal<
        typeof import("../../../../packages/database/document-session")
      >();

    return {
      ...real,
      readBrowserSessionSignal: () =>
        reads.queue.length > 0
          ? reads.queue.shift()
          : real.readBrowserSessionSignal(),
    };
  },
);

vi.mock(
  "../../../../packages/database/document-reload",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../packages/database/document-reload")
      >();

    return {
      ...actual,
      reloadDocument: vi.fn(),
      loadDocument: vi.fn(),
    };
  },
);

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

const originalFetch = window.fetch;

beforeAll(() => {
  window.history.replaceState(null, "", "/web-studio/collections/pages");
  window.fetch = underlyingFetch;
  window.sessionStorage.clear();
});

afterAll(() => {
  cleanup();
  window.fetch = originalFetch;
});

test("a session that changes between two cookie reads never sends a REST call without the document's claims (D-18, AL-2671 N6 PR 1: the reads are of the tab signal)", async () => {
  const { WebStudioDocument } =
    await import("../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-document");

  reads.queue.push(signalOf(PERSON_A));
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

  reads.queue.push(
    signalOf(PERSON_A),
    signalOf(PERSON_B),
    signalOf(PERSON_B),
    signalOf(PERSON_B),
  );
  await window.fetch("/web-studio/api/pages/7?draft=true", {
    method: "PATCH",
    body: "{}",
  });

  for (const headers of sent) {
    expect(headers.get("x-asym-assignment")).toBe(SCOPE.assignmentId);
    expect(headers.get("x-asym-tenant")).toBe(SCOPE.tenantId);
  }
});
