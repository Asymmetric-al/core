// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

const signalOf = (person: string) => `session-of-${person}`;

/**
 * Check of the fix lists, JR1: once a Web Studio document's scope is retired
 * (here, another person signed in in another tab), its calls to Payload's
 * REST routes and its server functions are not sent at all. Sent without the
 * document's claims, the server would act for the person signed in now, in
 * the organization the Web Studio cookie selects for them. Each answers the
 * refusal the platform's wrappers give, made in the browser.
 */

declare const jsdom: {
  cookieJar: { setCookieSync: (cookie: string, url: string) => void };
};

const reloadDocument = vi.fn();

const PERSON_A = "00000000-0000-4000-8000-0000000000c1";
const PERSON_B = "00000000-0000-4000-8000-0000000000c2";

const SCOPE = {
  userId: PERSON_A,
  tenantId: "00000000-0000-0000-0000-000000000002",
  assignmentId: "00000000-0000-4000-8000-0000000000b1",
  addressPrefix: "",
};

/**
 * The tab signal on loopback HTTP; the session cookie is HttpOnly, so this
 * opaque cookie is all a page can read of who is signed in (AL-2671 N6 PR 1).
 */
const SIGNAL = "asym-session";

function signInBrowserAs(userId: string) {
  jsdom.cookieJar.setCookieSync(
    `${SIGNAL}=${signalOf(userId)}; path=/`,
    document.URL,
  );
}

const sent: string[] = [];

const underlyingFetch = vi.fn(async (input: RequestInfo | URL) => {
  sent.push(input instanceof Request ? input.url : input.toString());

  return new Response("{}", { status: 200 });
});

beforeAll(() => {
  window.history.replaceState(null, "", "/web-studio/collections/pages");
  vi.stubGlobal("location", {
    protocol: document.location.protocol,
    host: document.location.host,
    origin: document.location.origin,
    href: document.location.href,
    pathname: document.location.pathname,
    reload: reloadDocument,
  });
  vi.stubGlobal("fetch", underlyingFetch);
  window.sessionStorage.clear();
});

afterAll(() => {
  cleanup();
  vi.unstubAllGlobals();
  jsdom.cookieJar.setCookieSync(`${SIGNAL}=; max-age=0; path=/`, document.URL);
});

test("sends no REST call and no server function once another person signed in, and answers the refusal in the browser (D-18, AL-2671 N6 PR 1: the other person shows in the tab signal)", async () => {
  signInBrowserAs(PERSON_A);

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
      <p>pages of Bravo Mission</p>
    </WebStudioDocument>,
  );
  expect(screen.getByText("pages of Bravo Mission")).toBeTruthy();

  signInBrowserAs(PERSON_B);
  const answers: Response[] = [];
  await act(async () => {
    answers.push(
      await window.fetch("/web-studio/api/pages/7?draft=true", {
        method: "PATCH",
        body: "{}",
      }),
      await window.fetch("/web-studio/collections/pages/7", {
        method: "POST",
        headers: { "next-action": "abc123" },
        body: "[]",
      }),
      await window.fetch("/web-studio/api/payload-locked-documents", {
        keepalive: true,
        method: "DELETE",
      }),
    );
  });

  expect(sent).toEqual([]);

  for (const answer of answers) {
    expect(answer.status).toBe(401);
    expect(answer.headers.get("x-asym-scope-refused")).toBe("retired");
  }

  expect(screen.queryByText("pages of Bravo Mission")).toBeNull();
  expect(reloadDocument).toHaveBeenCalledOnce();

  // A navigation of the document's own (its reload, a page request) is not
  // a scoped call and still goes out.
  await window.fetch("/web-studio/collections/pages");
  expect(sent).toEqual(["/web-studio/collections/pages"]);
});
