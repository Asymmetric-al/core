import { randomBytes, timingSafeEqual } from "node:crypto";

import {
  readNameGeneration,
  readNameTenantState,
  requestOrigin,
} from "@asym/auth/request-headers";
import {
  appBasePath,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";

import {
  clearLanding,
  CSRF_COOKIE,
  doorwayCookie,
  doorwayResponse,
  doorwayUnavailable,
  LANDING_COOKIE,
  refusedView,
  replayedView,
  type DoorwayContext,
} from "./doorway-page";
import { doorwayProducer } from "./doorway-producers";
import {
  isLinkSecret,
  landingDigest,
  newLandingId,
  openWithVerifier,
  sealWithLanding,
  verifierDigest,
} from "./link-seal";
import {
  readProtectedLanding,
  redeemProtectedLink,
  sealProtectedLanding,
} from "../identity/protected-links";

const CSRF_SECONDS = 30 * 60;
const MAX_BODY_BYTES = 4096;

function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) {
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
  const base = appBasePath();
  return {
    path: `${base}/auth/link/${selector}`,
    recoveryPath: `${base}/forgot-password`,
  };
}

function served(request: Request): number | null {
  if (!isServeUnderPathsEnabled()) return null;
  if (readNameTenantState(request.headers).kind !== "valid") return null;
  const generation = readNameGeneration(request.headers);
  return generation.kind === "valid" ? generation.generation : null;
}

type Selector = { params: Promise<{ selector: string }> };

export async function GET(request: Request, route: Selector) {
  const { selector } = await route.params;
  if (served(request) === null) return new Response(null, { status: 404 });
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

export async function HEAD(request: Request) {
  if (served(request) === null) return new Response(null, { status: 404 });
  return doorwayResponse(null);
}

async function readForm(request: Request): Promise<URLSearchParams | null> {
  const type = request.headers
    .get("content-type")
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  if (type !== "application/x-www-form-urlencoded") return null;
  const body = await request.text();
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) return null;
  return new URLSearchParams(body);
}

function trustedPost(request: Request, form: URLSearchParams): boolean {
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  const sameOrigin =
    (!!origin && origin === requestOrigin(request)) ||
    (origin === "null" && site === "same-origin");
  if (!sameOrigin) return false;
  const sent = form.get("csrf");
  const kept = readCookie(request, CSRF_COOKIE);
  return !!sent && !!kept && sameText(sent, kept);
}

export async function POST(request: Request, route: Selector) {
  const { selector } = await route.params;
  const nameGeneration = served(request);
  if (nameGeneration === null) return new Response(null, { status: 404 });
  const { path, recoveryPath } = paths(selector);
  const form = await readForm(request);
  if (!form || !isLinkSecret(selector) || !trustedPost(request, form))
    return doorwayResponse(refusedView(recoveryPath), { status: 403 });

  const csrf = form.get("csrf")!;
  const kept = readCookie(request, LANDING_COOKIE);
  const step = form.get("step");

  try {
    if (step === "redeem") {
      const verifier = form.get("verifier") ?? "";
      if (!isLinkSecret(verifier))
        return doorwayResponse(refusedView(recoveryPath), { status: 400 });
      const landingId = kept ?? newLandingId();
      const answer = await redeemProtectedLink({
        selector,
        verifierDigest: verifierDigest(selector, verifier),
        nameGeneration,
        landingDigest: landingDigest(landingId),
      });
      if (answer.status === "replayed")
        return doorwayResponse(replayedView(recoveryPath), { status: 409 });
      if (answer.status === "refused")
        return doorwayResponse(refusedView(recoveryPath), {
          status: 410,
          cookies: [clearLanding(path)],
        });
      const producer = doorwayProducer(answer.kind);
      if (!producer)
        return doorwayResponse(refusedView(recoveryPath), { status: 410 });
      const context: DoorwayContext = {
        request,
        selector,
        path,
        recoveryPath,
        nameGeneration,
        landingId,
        csrf,
      };
      if (answer.status === "redeemed") {
        const credential = openWithVerifier(answer.sealed, selector, verifier);
        const sealed =
          credential !== null &&
          (await sealProtectedLanding(
            landingDigest(landingId),
            nameGeneration,
            sealWithLanding(credential, landingId),
          ));
        if (!sealed)
          return doorwayResponse(refusedView(recoveryPath), { status: 410 });
      }
      return doorwayResponse(producer.landing(context), {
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

    if (!kept)
      return doorwayResponse(refusedView(recoveryPath), { status: 410 });
    const landing = await readProtectedLanding(
      landingDigest(kept),
      nameGeneration,
    );
    const producer =
      landing.status === "live" ? doorwayProducer(landing.kind) : undefined;
    if (!producer)
      return doorwayResponse(refusedView(recoveryPath), {
        status: 410,
        cookies: [clearLanding(path)],
      });
    return await producer.act(
      {
        request,
        selector,
        path,
        recoveryPath,
        nameGeneration,
        landingId: kept,
        csrf,
      },
      form,
    );
  } catch {
    console.error("[auth] protected_link_unavailable");
    return doorwayUnavailable(recoveryPath);
  }
}
