import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

import { parseRoleClass, ROLE_CLASS_HEADER } from "@asym/auth/request-headers";
import { withAppBasePath } from "@asym/database/app-base-path";

import type { CoreCookieName } from "@asym/auth/account-cookies";

const shownName = new AsyncLocalStorage<string | null>();

export const underDoorwayName = <T>(
  name: string | null,
  answer: () => Promise<T>,
): Promise<T> => shownName.run(name, answer);

export const DOORWAY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Cache-Control": "private, no-store, no-transform, max-age=0",
  "CDN-Cache-Control": "no-store",
  "Vercel-CDN-Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
});

export function doorwayPolicy(nonce: string): string {
  return `default-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; script-src 'nonce-${nonce}'; connect-src 'none'; img-src 'none'; font-src 'none'; media-src 'none'; worker-src 'none'; manifest-src 'none'; style-src 'nonce-${nonce}'; form-action 'self'`;
}

export const VERIFIER_FRAGMENT = /^#v1\.([A-Za-z0-9_-]{43})$/;

const BOOTSTRAP = `(function(){var m=/^#v1\\.([A-Za-z0-9_-]{43})$/.exec(location.hash);history.replaceState(null,"",location.pathname+location.search);var f=document.getElementById("verifier");if(m&&f){f.value=m[1];}var b=document.querySelector("form");if(b){var s=b.querySelector("button");b.addEventListener("submit",function(){s.disabled=true;});addEventListener("pageshow",function(){s.disabled=false;});}})();`;

const STYLE = `:root{color-scheme:light dark;--background:oklch(0.985 0.002 265);--foreground:oklch(0.145 0.015 265);--muted-foreground:oklch(0.45 0.008 265);--border:oklch(0.915 0.003 265);--input:oklch(0.915 0.003 265);--ring:oklch(0.205 0.015 265);--primary:oklch(0.205 0.015 265);--primary-foreground:oklch(0.985 0.002 265);--destructive:oklch(0.55 0.2 25);--radius:1rem}@media (prefers-color-scheme:dark){:root{--background:oklch(0.145 0.015 265);--foreground:oklch(0.94 0.002 265);--muted-foreground:oklch(0.6 0.005 265);--border:oklch(0.28 0.008 265);--input:oklch(0.28 0.008 265);--ring:oklch(0.94 0.002 265);--primary:oklch(0.94 0.002 265);--primary-foreground:oklch(0.205 0.015 265);--destructive:oklch(0.55 0.2 25);--radius:1rem}}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--background);color:var(--foreground);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}main{width:100%;max-width:400px;border:1px solid var(--border);border-radius:var(--radius);padding:24px;display:flex;flex-direction:column;gap:16px}h1{margin:0;font-size:20px;font-weight:600}.organization{font-size:14px;font-weight:500}p{margin:0;color:var(--muted-foreground)}form{display:flex;flex-direction:column;gap:12px}label{display:flex;flex-direction:column;gap:6px;font-size:14px;font-weight:500}input[type=password],input[type=text]{font:inherit;padding:8px 12px;border:1px solid var(--muted-foreground);border-radius:calc(var(--radius) - 4px);background:var(--background);color:var(--foreground)}input[aria-invalid=true]{border-color:var(--destructive)}button{font:inherit;font-weight:500;padding:10px 16px;border:0;border-radius:calc(var(--radius) - 4px);background:var(--primary);color:var(--primary-foreground);cursor:pointer}:focus-visible{outline:2px solid var(--ring);outline-offset:2px}.error{color:var(--foreground);border-left:3px solid var(--destructive);padding-left:8px;font-size:14px}a{color:var(--foreground)}`;

const PASSWORD_HINT_ID = "doorway-password-hint";
const ERROR_ID = "doorway-error";

export interface DoorwayForm {
  action: string;
  csrf: string;
  step: string;
  button: string;
  verifier?: boolean;
  password?: { label: string; hint: string };
  error?: string;
}

export interface DoorwayView {
  title: string;
  message: string;
  form?: DoorwayForm;
  link?: { href: string; label: string };
}

const ESCAPES = new Map<string, string>([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
]);

const escape = (value: string) =>
  value.replaceAll(/[&<>"']/g, (c) => ESCAPES.get(c) ?? c);

function formHtml(form: DoorwayForm): string {
  const fields = [
    `<input type="hidden" name="csrf" value="${escape(form.csrf)}">`,
    `<input type="hidden" name="step" value="${escape(form.step)}">`,
  ];

  if (form.verifier) {
    fields.push(`<input type="hidden" name="verifier" id="verifier" value="">`);
  }

  if (form.password) {
    const described = form.error
      ? `${PASSWORD_HINT_ID} ${ERROR_ID}`
      : PASSWORD_HINT_ID;

    const invalid = form.error ? ' aria-invalid="true" autofocus' : "";
    fields.push(
      `<label>${escape(form.password.label)}<input type="password" name="password" autocomplete="new-password" required minlength="8" maxlength="72" aria-describedby="${described}"${invalid}></label><p id="${PASSWORD_HINT_ID}">${escape(form.password.hint)}</p>`,
    );
  }

  if (form.error) {
    fields.push(
      `<p id="${ERROR_ID}" class="error" role="alert">${escape(form.error)}</p>`,
    );
  }

  return `<form method="post" action="${escape(form.action)}">${fields.join("")}<button type="submit">${escape(form.button)}</button></form>`;
}

export function renderDoorway(
  view: DoorwayView,
  nonce: string,
  organization: string | null = null,
): string {
  const title = organization ? `${view.title} | ${organization}` : view.title;

  const body = [
    organization ? `<p class="organization">${escape(organization)}</p>` : "",
    `<h1>${escape(view.title)}</h1>`,
    `<p>${escape(view.message)}</p>`,
    view.form ? formHtml(view.form) : "",
    view.link
      ? `<p><a href="${escape(view.link.href)}">${escape(view.link.label)}</a></p>`
      : "",
  ].join("");

  const script = view.form?.verifier
    ? `<script nonce="${nonce}">${BOOTSTRAP}</script>`
    : "";

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex,nofollow"><title>${escape(title)}</title><style nonce="${nonce}">${STYLE}</style></head><body><main>${body}</main>${script}</body></html>`;
}

export function doorwayResponse(
  view: DoorwayView | null,
  init: { status?: number; cookies?: readonly string[] } = {},
): Response {
  const nonce = randomBytes(16).toString("base64");
  const headers = new Headers(DOORWAY_HEADERS);
  headers.set("Content-Security-Policy", doorwayPolicy(nonce));

  for (const cookie of init.cookies ?? []) {
    headers.append("Set-Cookie", cookie);
  }

  if (view === null) {
    return new Response(null, { status: init.status ?? 200, headers });
  }

  headers.set("Content-Type", "text/html; charset=utf-8");

  return new Response(
    renderDoorway(view, nonce, shownName.getStore() ?? null),
    {
      status: init.status ?? 200,
      headers,
    },
  );
}

export function doorwayRedirect(
  location: string,
  cookies: readonly string[] = [],
): Response {
  const headers = new Headers(DOORWAY_HEADERS);
  headers.set("Location", location);

  for (const cookie of cookies) {
    headers.append("Set-Cookie", cookie);
  }

  return new Response(null, { status: 303, headers });
}

export const CSRF_COOKIE = "asym_doorway_csrf" satisfies CoreCookieName;
export const LANDING_COOKIE = "asym_landing" satisfies CoreCookieName;

export function doorwayCookie(
  name: string,
  value: string,
  path: string,
  maxAge: number,
  sameSite: "Strict" | "Lax",
): string {
  const seconds = Math.max(0, Math.floor(maxAge));
  const ended = seconds === 0 ? "; Expires=Thu, 01 Jan 1970 00:00:00 GMT" : "";

  return `${name}=${value}; Path=${path}; Max-Age=${seconds}${ended}; Secure; HttpOnly; SameSite=${sameSite}`;
}

export const clearLanding = (path: string) =>
  doorwayCookie(LANDING_COOKIE, "", path, 0, "Lax");

export type DoorwaySurface = "donor_account" | "staff" | "missionary";

const SURFACE_OF_ROLE_CLASS = {
  donor: "donor_account",
  staff: "staff",
  missionary: "missionary",
} as const satisfies Readonly<Record<string, DoorwaySurface>>;

export function surfaceOfRequest(request: {
  headers: { get: (name: string) => string | null };
}): DoorwaySurface | null {
  const roleClass = parseRoleClass(request.headers.get(ROLE_CLASS_HEADER));

  return roleClass ? SURFACE_OF_ROLE_CLASS[roleClass] : null;
}

export interface DoorwayContext {
  request: Request;
  selector: string;
  path: string;
  recoveryPath: string;
  tenantId: string;
  nameGeneration: number;
  surface: DoorwaySurface;
  landingId: string;
  press?: DoorwayAdmission["press"];
  resumingConfirmation?: boolean;
  csrf: string;
}

export interface DoorwayAdmission {
  press: "fresh" | "resumed";
  recipientUserId: string | null;
  path: string;
  recoveryPath: string;
  csrf: string;
}

export interface DoorwayProducer<Kind extends string = string> {
  kind: Kind;
  admit?: (admission: DoorwayAdmission) => Promise<Response | null>;
  stillFinishing?: (context: DoorwayContext) => Promise<Response>;
  landing: (
    context: DoorwayContext,
    error?: string,
  ) => DoorwayView | Promise<DoorwayView>;
  act: (context: DoorwayContext, form: URLSearchParams) => Promise<Response>;
}

export function refusedView(recoveryPath: string): DoorwayView {
  return {
    title: "This link can’t be used",
    message:
      "It may have expired, been used already, or been replaced by a newer one. Ask for a new link.",
    link: { href: recoveryPath, label: "Ask for a new link" },
  };
}

export function replayedView(recoveryPath: string): DoorwayView {
  return {
    title: "This link was already opened",
    message:
      "A link works once, in the browser that opened it. If that wasn’t you, ask for a new link.",
    link: { href: recoveryPath, label: "Ask for a new link" },
  };
}

export function doorwayRefused(
  context: { path: string; recoveryPath: string },
  step?: string | null,
) {
  const view =
    step === "confirm"
      ? {
          title: "This link can’t be used",
          message:
            "It may have expired, been used already, or been replaced by a newer one. If you confirmed both links, try signing in with your new e-mail address. You can request new links from your account.",
          link: { href: withAppBasePath("/login"), label: "Sign in" },
        }
      : refusedView(context.recoveryPath);

  return doorwayResponse(view, {
    status: 410,
    cookies: [clearLanding(context.path)],
  });
}

export const unavailableView = (recoveryPath: string): DoorwayView => ({
  title: "We can’t open this link right now",
  message: "Your link may still work. Try again in a few minutes.",
  link: { href: recoveryPath, label: "Ask for a new link" },
});

export const busyView: DoorwayView = {
  title: "Many people are signing in from here right now",
  message: "Wait a minute, then open the link in your email again.",
};

export const unfinishedView = (recoveryPath: string): DoorwayView => ({
  title: "We couldn’t finish signing you in",
  message: "Ask for a new email.",
  link: { href: recoveryPath, label: "Ask for a new email" },
});

export const doorwayUnavailable = (recoveryPath: string) =>
  doorwayResponse(unavailableView(recoveryPath), { status: 503 });

export const SWITCH_STEP = "switch";

type SwitchPlace = Pick<DoorwayAdmission, "path" | "csrf">;

const switchForm = ({ path, csrf }: SwitchPlace): DoorwayForm => ({
  action: path,
  csrf,
  step: SWITCH_STEP,
  button: "Sign out and continue",
});

export const otherAccountView = (
  place: SwitchPlace,
  message: string,
): DoorwayView => ({
  title: "You’re signed in with a different account",
  message,
  form: switchForm(place),
});

export const signOutFailedView = (place: SwitchPlace): DoorwayView => ({
  title: "We couldn’t sign you out",
  message: "You may still be signed in. Try again in a few minutes.",
  form: switchForm(place),
});
