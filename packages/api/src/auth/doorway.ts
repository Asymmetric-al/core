import { randomBytes, timingSafeEqual } from "node:crypto";

import { ownCookieName, ownCookieRoute } from "@asym/auth/account-cookies";
import type { CoreCookieName } from "@asym/auth/account-cookies";
import {
  isOrganizationNameRequest,
  organizationNameRefusalResponse,
  requestHost,
} from "@asym/auth/organization-name";
import {
  accountTenantIdOf,
  readAccountTenantState,
  requestOrigin,
} from "@asym/auth/request-headers";
import {
  appBasePath,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";
import { signInPathAfter } from "@asym/database/session-end";
import { NextResponse } from "next/server";

import { refusedClaim } from "./doorway-account-claim";
import {
  pledgesPath,
  refusedMonthlyGiftProof,
} from "./doorway-monthly-gift-proof";
import {
  clearLanding,
  CSRF_COOKIE,
  DOORWAY_HEADERS,
  doorwayCookie,
  doorwayRefused,
  doorwayResponse,
  doorwayUnavailable,
  LANDING_COOKIE,
  refusedView,
  replayedView,
  signOutFailedView,
  surfaceOfRequest,
  SWITCH_STEP,
} from "./doorway-page";
import type { DoorwayContext, DoorwaySurface } from "./doorway-page";
import { withDoorwayName } from "./doorway-name";
import { doorwayProducer } from "./doorway-producers";
import { pressSignIn } from "./doorway-sign-in";
import {
  CORE_LINK_GENERATION,
  isLinkSecret,
  landingDigest,
  newLandingId,
  openWithVerifier,
  sealWithLanding,
  verifierDigest,
} from "./link-seal";
import { endBrowserSession } from "./signout";
import {
  openLoginConfirmation,
  pressProtectedLink,
  readProtectedLanding,
  readProtectedLinkOrigin,
} from "../identity/protected-links";

const CSRF_SECONDS = 30 * 60;
const MAX_BODY_BYTES = 4096;

function readCookie(request: Request, name: CoreCookieName): string | null {
  const kept = ownCookieName(request, name);

  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");

    if (key === kept) {
      const value = rest.join("=");

      return isLinkSecret(value) ? value : null;
    }
  }

  return null;
}

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);

  return left.length === right.length && timingSafeEqual(left, right);
}

function paths(selector: string) {
  const base = isServeUnderPathsEnabled() ? appBasePath() : "";

  return {
    path: `${base}/auth/link/${selector}`,
    recoveryPath: `${base}/forgot-password`,
  };
}

function served(request: Request): DoorwaySurface | null {
  if (isOrganizationNameRequest(request)) {
    return null;
  }

  return surfaceOfRequest(request);
}

type Selector = { params: Promise<{ selector: string }> };

async function showDoorway(request: Request, route: Selector) {
  const { selector } = await route.params;

  if (served(request) === null) {
    return organizationNameRefusalResponse();
  }

  const { path } = paths(isLinkSecret(selector) ? selector : "invalid");
  const csrf = randomBytes(32).toString("base64url");

  return doorwayResponse(
    {
      title: "Continue",
      message: "Press the button to continue in this browser.",
      form: {
        action: path,
        csrf,
        step: "redeem",
        verifier: true,
        button: "Continue",
      },
    },
    {
      cookies: [doorwayCookie(CSRF_COOKIE, csrf, path, CSRF_SECONDS, "Strict")],
    },
  );
}

async function answerWithoutName(route: Selector) {
  const { selector } = await route.params;

  return doorwayUnavailable(paths(selector).recoveryPath);
}

export const GET = ownCookieRoute((request, route: Selector) =>
  withDoorwayName(
    request,
    () => showDoorway(request, route),
    () => answerWithoutName(route),
  ),
);

export async function HEAD(request: Request) {
  if (served(request) === null) {
    return organizationNameRefusalResponse();
  }

  return doorwayResponse(null);
}

async function readForm(request: Request): Promise<URLSearchParams | null> {
  const type = request.headers
    .get("content-type")
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();

  if (type !== "application/x-www-form-urlencoded") {
    return null;
  }

  const body = await request.text();

  if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
    return null;
  }

  return new URLSearchParams(body);
}

function trustedPost(request: Request, form: URLSearchParams): boolean {
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");

  if (site !== null && site !== "same-origin") {
    return false;
  }

  const sameOrigin =
    (!!origin && origin === requestOrigin(request)) ||
    (origin === "null" && site === "same-origin");

  if (!sameOrigin) {
    return false;
  }

  const sent = form.get("csrf");
  const kept = readCookie(request, CSRF_COOKIE);

  return !!sent && !!kept && sameText(sent, kept);
}

function onAddressOf(
  request: Request,
  link: { tenantId: string; host: string },
): boolean {
  return (
    link.host === requestHost(request).toLowerCase() ||
    link.tenantId === accountTenantIdOf(readAccountTenantState(request.headers))
  );
}

type SignedOutAnswer = (response: NextResponse) => NextResponse;

async function switchAccount(
  request: Request,
  place: { path: string; csrf: string },
  onSignedOut: SignedOutAnswer,
): Promise<Response> {
  let ended: Awaited<ReturnType<typeof endBrowserSession>>;

  try {
    ended = await endBrowserSession(
      request,
      () =>
        new NextResponse(null, {
          status: 303,
          headers: {
            ...DOORWAY_HEADERS,
            Location: `${appBasePath()}${signInPathAfter("signed_out")}`,
          },
        }),
    );
  } catch {
    ended = "failed";
  }

  if (ended instanceof NextResponse) {
    return onSignedOut(ended);
  }

  console.error("[auth] doorway_sign_out_failed");

  return doorwayResponse(signOutFailedView(place), { status: 503 });
}

async function answerPost(
  request: Request,
  route: Selector,
  producerFor: typeof doorwayProducer,
  onSignedOut: SignedOutAnswer,
) {
  const { selector } = await route.params;
  const surface = served(request);

  if (surface === null) {
    return organizationNameRefusalResponse();
  }

  const { path, recoveryPath } = paths(selector);
  const form = await readForm(request);

  if (!form || !isLinkSecret(selector) || !trustedPost(request, form)) {
    return doorwayResponse(refusedView(recoveryPath), { status: 403 });
  }

  const csrf = form.get("csrf");

  if (!csrf) {
    return doorwayResponse(refusedView(recoveryPath), { status: 403 });
  }

  const step = form.get("step");

  if (step === SWITCH_STEP) {
    return await switchAccount(request, { path, csrf }, onSignedOut);
  }

  const kept = readCookie(request, LANDING_COOKIE);

  const refused = () => {
    if (surface === "donor_account" && step === "claim") {
      return refusedClaim(path);
    }

    if (surface === "donor_account" && step === "prove") {
      return refusedMonthlyGiftProof(path);
    }

    return doorwayRefused({ path, recoveryPath }, step);
  };

  try {
    const origin = await readProtectedLinkOrigin(selector);

    if (
      !origin ||
      !onAddressOf(request, origin) ||
      origin.surface !== surface
    ) {
      return refused();
    }

    const name = {
      tenantId: origin.tenantId,
      nameGeneration: CORE_LINK_GENERATION,
    };

    const contextFor = (landingId: string): DoorwayContext => ({
      request,
      selector,
      path,
      recoveryPath,
      tenantId: name.tenantId,
      nameGeneration: name.nameGeneration,
      surface,
      landingId,
      csrf,
    });

    if (step === "redeem") {
      const verifier = form.get("verifier") ?? "";

      if (!isLinkSecret(verifier)) {
        return doorwayResponse(refusedView(recoveryPath), { status: 400 });
      }

      const accountTenantId = accountTenantIdOf(
        readAccountTenantState(request.headers),
      );

      const signIn =
        surface === "donor_account" && accountTenantId === origin.tenantId
          ? await pressSignIn({
              request,
              tenantId: origin.tenantId,
              selector,
              verifier,
              path,
              csrf,
            })
          : null;

      if (signIn) {
        return signIn;
      }

      const fresh = newLandingId();

      const pressKey = {
        selector,
        surface,
        verifierDigest: verifierDigest(selector, verifier),
        nameGeneration: name.nameGeneration,
        existingLandingDigest: kept ? landingDigest(kept) : null,
        newLandingDigest: landingDigest(fresh),
      };

      let answer = await pressProtectedLink({
        ...pressKey,
        landingSealed: null,
      });

      if (answer.status === "resumed" || answer.status === "sealable") {
        if (answer.surface !== surface) {
          return refused();
        }

        const stop = await producerFor(answer.kind)?.admit?.({
          press: answer.status === "resumed" ? "resumed" : "fresh",
          recipientUserId: answer.recipientUserId,
          path,
          recoveryPath,
          csrf,
        });

        if (stop) {
          return stop;
        }
      }

      if (answer.status === "sealable") {
        const link = {
          tenantId: name.tenantId,
          nameGeneration: name.nameGeneration,
          surface,
          kind: answer.kind,
          selector,
        };

        const credential = openWithVerifier(answer.sealed, verifier, link);

        if (credential === null) {
          return refused();
        }

        answer = await pressProtectedLink({
          ...pressKey,
          landingSealed: sealWithLanding(credential, fresh, link),
        });
      }

      if (answer.status === "replayed") {
        return doorwayResponse(replayedView(recoveryPath), {
          status: 409,
          cookies: [clearLanding(path)],
        });
      }

      if (
        answer.status === "refused" ||
        answer.status === "sealable" ||
        answer.surface !== surface
      ) {
        return refused();
      }

      const producer = producerFor(answer.kind);

      if (!producer) {
        return refused();
      }

      const landingId = answer.status === "redeemed" ? fresh : kept;

      if (!landingId) {
        return refused();
      }

      const view = await producer.landing({
        ...contextFor(landingId),
        press: answer.status === "redeemed" ? "fresh" : "resumed",
      });

      return doorwayResponse(view, {
        cookies: [
          doorwayCookie(
            LANDING_COOKIE,
            landingId,
            path,
            answer.landingSeconds,
            "Lax",
          ),
        ],
      });
    }

    if (!kept) {
      return refused();
    }

    const key = {
      selector,
      surface,
      landingDigest: landingDigest(kept),
      nameGeneration: name.nameGeneration,
    };

    let landing = await readProtectedLanding(key);

    if (
      (step === "password" || step === "show") &&
      (landing.status === "refused" ||
        (landing.kind === "invitation" && landing.state === "redeemed"))
    ) {
      const retry = await openLoginConfirmation(key);

      if (retry) {
        const resume = producerFor(retry.kind);

        if (!resume) {
          return refused();
        }

        if (retry.status === "busy") {
          return resume.stillFinishing
            ? await resume.stillFinishing(contextFor(kept))
            : refused();
        }

        return await resume.act(
          { ...contextFor(kept), resumingConfirmation: true },
          form,
        );
      }

      if (landing.status === "refused") {
        landing = await readProtectedLanding(key);
      }
    }

    const producer =
      landing.status === "live" && landing.surface === surface
        ? producerFor(landing.kind)
        : undefined;

    if (!producer) {
      return refused();
    }

    return await producer.act(contextFor(kept), form);
  } catch {
    console.error("[auth] protected_link_unavailable");

    return doorwayUnavailable(
      surface === "donor_account" && step === "prove"
        ? pledgesPath()
        : recoveryPath,
    );
  }
}

export const postToDoorway = ownCookieRoute(
  (
    request,
    route: Selector,
    producerFor: typeof doorwayProducer,
    onSignedOut: SignedOutAnswer = (response) => response,
  ): Promise<Response> =>
    withDoorwayName(
      request,
      () => answerPost(request, route, producerFor, onSignedOut),
      () => answerWithoutName(route),
    ),
);

export function doorwayPost(onSignedOut?: SignedOutAnswer) {
  return async (request: Request, route: Selector) =>
    await postToDoorway(request, route, doorwayProducer, onSignedOut);
}

export const POST = doorwayPost();
