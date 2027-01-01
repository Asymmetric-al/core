import { assert } from "vitest";

import { createAuthRequests } from "./next-auth-request";
import {
  createSignInWorld,
  HOST_A,
  HOST_B,
  TENANT_A,
  VISITOR,
} from "./sign-in-world";
import type { AuthMail } from "../../../packages/api/src/auth/auth-mail";
import { GET, POST as pressPost } from "../../../packages/api/src/auth/doorway";
import { POST as passwordPost } from "../../../packages/api/src/auth/sign-in";
import { POST as codePost } from "../../../packages/api/src/auth/sign-in-code";
import { signInLinkRoute } from "../../../packages/api/src/auth/sign-in-link-request";

export type Browser = Map<string, string>;

export interface Place {
  tenant?: string | null;
  browser?: Browser;
  visitor?: string;
}

export interface Mailed {
  selector: string;
  verifier: string;
  code: string;
}

interface Setting {
  home: string;
  hostOf: (tenant: string) => string;
  mailRoute: (request: Request) => Promise<Response>;
  mailTo: (email: string) => string;
}

export function createVisits({ home, hostOf, mailRoute, mailTo }: Setting) {
  const requests = createAuthRequests({ keepsCookies: true });

  async function send(
    path: string,
    init: { body?: string; type?: string },
    handle: (request: Request) => Promise<Response>,
    { tenant = home, browser = new Map(), visitor = VISITOR }: Place,
  ): Promise<Response> {
    const host = hostOf(tenant ?? home);

    const headers = new Headers({
      host,
      origin: `https://${host}`,
      "sec-fetch-site": "same-origin",
      "x-asym-role-class": "donor",
      "x-forwarded-for": visitor,
      cookie: [...browser]
        .map(([name, value]) => `${name}=${value}`)
        .join("; "),
    });

    if (tenant !== null) {
      headers.set("x-asym-account-tenant", tenant);
    }

    if (init.type) {
      headers.set("content-type", init.type);
    }

    const response = await requests.inRequest(
      new Request(`https://${host}${path}`, {
        method: init.body === undefined ? "GET" : "POST",
        headers,
        body: init.body,
      }),
      handle,
    );

    for (const line of response.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const cut = pair.indexOf("=");
      const name = pair.slice(0, cut);
      const value = pair.slice(cut + 1);

      if (value === "" || /max-age=0(?:;|$)/i.test(line)) {
        browser.delete(name);
      } else {
        browser.set(name, value);
      }
    }

    return response;
  }

  const sendJson = (
    path: string,
    body: unknown,
    handle: (request: Request) => Promise<Response>,
    place: Place,
  ) =>
    send(
      path,
      { body: JSON.stringify(body), type: "application/json" },
      handle,
      place,
    );

  const askMail = (email: string, place: Place & { next?: string } = {}) =>
    sendJson(
      "/api/auth/sign-in-link",
      { email, next: place.next },
      mailRoute,
      place,
    );

  function linkIn(text: string): Pick<Mailed, "selector" | "verifier"> {
    const link = /\/auth\/link\/([\w-]+)#v1\.([\w-]+)/.exec(text);
    assert.isNotNull(link);

    return { selector: link[1] ?? "", verifier: link[2] ?? "" };
  }

  async function readMail(email: string): Promise<Mailed> {
    await requests.settle();
    const text = mailTo(email);
    const code = /(\d{4}) (\d{4})/.exec(text);
    assert.isNotNull(code);

    return { ...linkIn(text), code: `${code[1]}${code[2]}` };
  }

  async function askForMail(
    email: string,
    place: Place & { next?: string } = {},
  ): Promise<Mailed> {
    await askMail(email, place);

    return await readMail(email);
  }

  const enterCode = (code: unknown, place: Place = {}) =>
    sendJson("/api/auth/sign-in-code", { code }, codePost, place);

  const enterPassword = (email: string, password: string, place: Place = {}) =>
    sendJson("/api/auth/sign-in", { email, password }, passwordPost, place);

  const routeOf = (selector: string) => ({
    params: Promise.resolve({ selector }),
  });

  const openLink = (
    { selector }: Pick<Mailed, "selector">,
    place: Place = {},
  ): Promise<Response> =>
    send(
      `/auth/link/${selector}`,
      {},
      (request) => GET(request, routeOf(selector)),
      place,
    );

  const submitStep = (
    selector: string,
    fields: Record<string, string>,
    place: Place & { browser: Browser },
  ): Promise<Response> =>
    send(
      `/auth/link/${selector}`,
      {
        body: new URLSearchParams({
          csrf:
            place.browser.get("doorway-csrf") ??
            place.browser.get("asym_doorway_csrf") ??
            "",
          ...fields,
        }).toString(),
        type: "application/x-www-form-urlencoded",
      },
      (request) => pressPost(request, routeOf(selector)),
      place,
    );

  async function pressLink(
    { selector, verifier }: Pick<Mailed, "selector" | "verifier">,
    place: Place = {},
  ): Promise<Response> {
    const browser = place.browser ?? new Map<string, string>();
    await openLink({ selector }, { ...place, browser });

    return await submitStep(
      selector,
      { step: "redeem", verifier },
      { ...place, browser },
    );
  }

  return {
    settle: requests.settle,
    send,
    sendJson,
    askMail,
    linkIn,
    readMail,
    askForMail,
    enterCode,
    enterPassword,
    openLink,
    pressLink,
    submitStep,
    inRequest: requests.inRequest,
  };
}

export function createSignInVisit() {
  const { world, session, install } = createSignInWorld();
  const mails: AuthMail[] = [];

  const visits = createVisits({
    home: TENANT_A,
    hostOf: (tenant) => (tenant === TENANT_A ? HOST_A : HOST_B),
    mailRoute: signInLinkRoute({
      authMailConsent: async () => ({ allowed: true }),
      deliverAuthMail: async (_request, mail) => {
        mails.push(mail);

        return { status: "sent" };
      },
    }),
    mailTo: () => mails.at(-1)?.text ?? "",
  });

  return { ...visits, world, session, install, mails };
}

export const isSignedIn = (browser: Browser): boolean =>
  [...browser.keys()].some((name) => name.includes("session"));
