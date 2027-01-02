import { parseArgs } from "node:util";

import {
  isRefused,
  REFUSAL_PROBES,
} from "../../packages/api/src/domains/website-refusals.ts";
import { CMS_POOL_VERDICTS } from "../../packages/api/src/health/release-contract.mjs";

export const CHECK_BUDGET_MS = 3 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;

export const CHECK_DOMAINS_USAGE =
  "Usage: vercel-release.mjs check-domains --site-url https://<website> [--site-path /<page>] [--require-sign-in]";

export const CORE_NAME_SUFFIXES = Object.freeze([
  "asymmetric.al",
  "asymmetrical.org",
]);

export const SITE_REFUSALS = Object.freeze([
  ...REFUSAL_PROBES,
  { method: "GET", path: "/register" },
  { method: "GET", path: "/forgot-password" },
  { method: "GET", path: "/forgot-password/callback" },
  { method: "GET", path: "/auth/link/release-check" },
  { method: "GET", path: "/auth/hand-off" },
  { method: "GET", path: "/api/auth/session" },
  { method: "POST", path: "/api/auth/sign-in-code" },
  { method: "POST", path: "/api/auth/sign-in-link" },
  { method: "POST", path: "/api/auth/registration" },
  { method: "POST", path: "/api/auth/signout" },
  { method: "GET", path: "/admin" },
  { method: "GET", path: "/missionary" },
  { method: "GET", path: "/web-studio" },
]);

const PROBE_COOKIES = [
  "sb-access-token=probe",
  "sb-probe-auth-token=probe",
  "asym-session=probe",
  "__Host-asym-session=probe",
];

const encoded = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

function expiredSession() {
  const expiresAt = Math.floor(Date.now() / 1000) - 24 * 60 * 60;

  const accessToken = [
    encoded({ alg: "HS256", typ: "JWT" }),
    encoded({ sub: "probe", session_id: "probe", exp: expiresAt }),
    "probe",
  ].join(".");

  const session = encoded({
    access_token: accessToken,
    refresh_token: "probe",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expiresAt,
    user: { id: "probe" },
  });

  return `base64-${session}`;
}

const sessionCookies = (projectRef) =>
  [
    ...PROBE_COOKIES,
    ...(projectRef
      ? [`__Host-sb-${projectRef}-auth-token=${expiredSession()}`]
      : []),
  ].join("; ");

const SHA = /^[a-f0-9]{40}$/;
const PROJECT_REF = /^[a-z0-9]{20}$/;
const NOT_PUBLIC_SUFFIXES = ["localhost", "local", "internal", "vercel.app"];

const isUnder = (host, suffix) =>
  host === suffix || host.endsWith(`.${suffix}`);

const isLoopback = ({ hostname }) =>
  hostname === "localhost" ||
  hostname === "[::1]" ||
  /^127(?:\.\d{1,3}){3}$/.test(hostname);

const isPublicName = ({ hostname }) =>
  /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(hostname) &&
  !/^[\d.]+$/.test(hostname) &&
  ![...NOT_PUBLIC_SUFFIXES, ...CORE_NAME_SUFFIXES].some((suffix) =>
    isUnder(hostname, suffix),
  );

const isBareOrigin = (url) =>
  url.href === `${url.origin}/` && ["http:", "https:"].includes(url.protocol);

function websiteUrl(value, allowLoopback) {
  const url = URL.canParse(value) ? new URL(value) : null;

  const admitted =
    url !== null &&
    isBareOrigin(url) &&
    ((url.protocol === "https:" && !url.port && isPublicName(url)) ||
      (allowLoopback && isLoopback(url)));

  if (!admitted) {
    throw new Error(
      "The test website must be an https address on an organization's own public name, with no path, port or sign-in details; a Core name, an IP address or a local name is refused. Nothing was asked.",
    );
  }

  return url;
}

function coreUrl(app, value, allowLoopback) {
  const url = URL.canParse(value) ? new URL(value) : null;

  if (
    url === null ||
    !isBareOrigin(url) ||
    (url.protocol !== "https:" && !(allowLoopback && isLoopback(url)))
  ) {
    throw new Error(
      `${app}: Core's own address must be an https origin. Nothing was asked.`,
    );
  }

  return url;
}

function assertInputs({
  site,
  sitePath,
  core,
  bypassSecrets,
  credentials,
  requireSignIn,
  sha,
  projectRef,
}) {
  if (
    !sitePath.startsWith("/") ||
    /[?#]/.test(sitePath) ||
    !URL.canParse(sitePath, site) ||
    new URL(sitePath, site).origin !== site.origin
  ) {
    throw new Error(
      "The public path must start with /, stay on the test website and carry no query (?) or fragment (#). Nothing was asked.",
    );
  }

  for (const [app, base] of Object.entries(core)) {
    if (bypassSecrets[app] && base.protocol !== "https:") {
      throw new Error(
        `The protection value is sent only over https; ${base.origin} is not. Nothing was asked.`,
      );
    }
  }

  if (sha && !SHA.test(sha)) {
    throw new Error("RELEASE_SHA is not a full commit SHA. Nothing was asked.");
  }

  if (projectRef && !PROJECT_REF.test(projectRef)) {
    throw new Error(
      "RELEASE_SUPABASE_PROJECT_REF is not a valid Supabase project ref. Nothing was asked.",
    );
  }

  const unread = Object.keys(core).filter((app) => !bypassSecrets[app]);

  if (projectRef && unread.length > 0) {
    throw new Error(
      `RELEASE_SUPABASE_PROJECT_REF needs every app's VERCEL_<APP>_AUTOMATION_BYPASS_SECRET, because an app names its database only to that value; missing for ${unread.join(", ")}. Nothing was asked.`,
    );
  }

  const given = [credentials?.email, credentials?.password].filter(Boolean);

  if (given.length === 1) {
    throw new Error(
      "Give both the test sign-in email and its password, or neither. Nothing was asked.",
    );
  }

  if (requireSignIn && given.length === 0) {
    throw new Error(
      "A sign-in proof was required, but no test sign-in was given (RELEASE_CHECK_SIGN_IN_EMAIL and RELEASE_CHECK_SIGN_IN_PASSWORD). Nothing was asked.",
    );
  }

  return given.length === 2;
}

function createAsker({ request, timeoutMs, deadline }) {
  return async function ask(base, path, { bounded = true, ...init } = {}) {
    const left = bounded ? deadline - Date.now() : timeoutMs;

    if (left <= 0) {
      return { problem: "was not asked: the time budget was spent" };
    }

    try {
      const response = await request(new URL(path, base), {
        method: "GET",
        cache: "no-store",
        ...init,
        redirect: "manual",
        signal: AbortSignal.timeout(Math.min(timeoutMs, left)),
      });

      return {
        status: response.status,
        location: response.headers.get("location"),
        cacheControl: response.headers.get("cache-control"),
        contentType: response.headers.get("content-type") ?? "",
        cookies: response.headers.getSetCookie(),
        text: await response.text(),
        problem: null,
      };
    } catch {
      return { problem: "gave no answer", answerLost: true };
    }
  };
}

function jsonOf(answer) {
  try {
    return JSON.parse(answer.text);
  } catch {
    return null;
  }
}

function statusProblem(answer, expected, base) {
  if (answer.problem) {
    return answer.problem;
  }

  if (answer.status === expected) {
    return null;
  }

  if (answer.status >= 300 && answer.status < 400 && answer.location) {
    const elsewhere =
      !URL.canParse(answer.location, base) ||
      new URL(answer.location, base).origin !== base.origin;

    return `redirected${elsewhere ? " to another origin" : ""} (HTTP ${answer.status})`;
  }

  return `answered HTTP ${answer.status}`;
}

function pageProblem(answer, base) {
  const problem = statusProblem(answer, 200, base);

  if (problem) {
    return problem;
  }

  if (!/^text\/html\b/i.test(answer.contentType)) {
    return "did not answer with an HTML page";
  }

  return answer.text.trim() ? null : "answered an empty page";
}

function refusalProblem(answer, base) {
  const problem = statusProblem(answer, 404, base);

  if (problem) {
    return problem;
  }

  const refused = isRefused({
    kind: "answered",
    status: answer.status,
    location: answer.location,
    cacheControl: answer.cacheControl,
    setCookieCount: answer.cookies.length,
  });

  if (refused) {
    return null;
  }

  if (answer.location !== null) {
    return "sent a Location header";
  }

  return answer.cookies.length > 0
    ? "set a cookie"
    : "omitted Cache-Control: no-store";
}

function cmsPoolProblem(verdict) {
  if (verdict === "runtime") {
    return null;
  }

  if (verdict === undefined || verdict === null) {
    return "carries no verdict on Payload's database pool";
  }

  if (!CMS_POOL_VERDICTS.includes(verdict)) {
    return "carries an unknown verdict on Payload's database pool";
  }

  return verdict === "refused"
    ? "reports that Payload's database pool was refused: it does not run as cms_runtime"
    : `reports Payload's database pool as ${verdict}`;
}

function migrationProblem(answer, { app, base, bypassSecret, expected }) {
  const problem = statusProblem(answer, 200, base);

  if (problem) {
    return problem;
  }

  const body = jsonOf(answer);

  if (body?.status !== "ok") {
    return "did not report ok";
  }

  if (!bypassSecret) {
    return null;
  }

  if (!body.release) {
    return "did not accept the bypass value";
  }

  if (expected.sha && body.release.commit !== expected.sha) {
    return "reports another commit";
  }

  if (body.release.serveUnderPaths !== expected.serveUnderPaths) {
    return "reports another serve-under-paths state";
  }

  if (
    expected.projectRef &&
    body.database?.supabaseProjectRef !== expected.projectRef
  ) {
    return "reads another database";
  }

  return app === "admin" ? cmsPoolProblem(body.cmsPool) : null;
}

function healthProblem(answer, { app, base, expected }) {
  const problem = statusProblem(answer, 200, base);

  if (problem) {
    return problem;
  }

  const body = jsonOf(answer);

  if (body?.status !== "ok" || body.observability?.surface !== app) {
    return `is not ${app}'s own healthy answer`;
  }

  return expected.sha && body.observability.release?.commit !== expected.sha
    ? "reports another commit"
    : null;
}

async function checkHealth({
  ask,
  app,
  base,
  healthBase = base,
  pathPrefix,
  bypassSecret,
  expected,
}) {
  const [health, migrations] = await Promise.all([
    ask(healthBase, `${pathPrefix}/api/health`),
    ask(base, `${pathPrefix}/api/health/migrations`, {
      headers: bypassSecret
        ? { "x-vercel-protection-bypass": bypassSecret }
        : {},
    }),
  ]);

  const problems = {
    "/api/health": healthProblem(health, { app, base: healthBase, expected }),
    "/api/health/migrations": migrationProblem(migrations, {
      app,
      base,
      bypassSecret,
      expected,
    }),
  };

  return {
    app,
    origin: base.origin,
    detail: bypassSecret ? "identified" : "status only",
    failures: Object.entries(problems)
      .filter(([, problem]) => problem)
      .map(([path, problem]) => `${app}: ${path} ${problem}`),
  };
}

function keepCookies(jar, cookies) {
  for (const cookie of cookies) {
    const [pair, ...attributes] = cookie.split(";");
    const index = pair.indexOf("=");
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();

    const ended = attributes.some((attribute) =>
      /^\s*max-age\s*=\s*(?:0|-\d+)\s*$/i.test(attribute),
    );

    if (index < 1 || !value || ended) {
      jar.delete(name);
    } else {
      jar.set(name, value);
    }
  }
}

const cookieHeader = (jar) =>
  [...jar].map(([name, value]) => `${name}=${value}`).join("; ");

async function proveSignIn({ ask, base, credentials }) {
  const jar = new Map();
  const headers = { "content-type": "application/json", origin: base.origin };

  const signedIn = await ask(base, "/api/auth/sign-in", {
    method: "POST",
    headers,
    body: JSON.stringify({
      email: credentials.email,
      password: credentials.password,
    }),
  });

  keepCookies(jar, signedIn.cookies ?? []);
  const failures = [];
  const refused = statusProblem(signedIn, 200, base);

  if (refused) {
    const mayBeOpen = signedIn.answerLost
      ? "; the test session may still be open on the server, so check the test account and end its sessions"
      : "";

    failures.push(`sign-in: /api/auth/sign-in ${refused}${mayBeOpen}`);
  } else if (jsonOf(signedIn)?.ok !== true) {
    failures.push("sign-in: /api/auth/sign-in did not report ok");
  } else if (jar.size === 0) {
    failures.push("sign-in: /api/auth/sign-in set no session cookie");
  } else {
    const session = await ask(base, "/api/auth/session", {
      headers: { cookie: cookieHeader(jar) },
    });

    keepCookies(jar, session.cookies ?? []);
    const problem = statusProblem(session, 200, base);

    if (problem) {
      failures.push(`sign-in: /api/auth/session ${problem}`);
    } else if (!jsonOf(session)?.user?.id) {
      failures.push(
        "sign-in: /api/auth/session did not recognize the signed-in person",
      );
    }
  }

  if (jar.size > 0) {
    const ended = await ask(base, "/api/auth/signout", {
      bounded: false,
      method: "POST",
      headers: { ...headers, cookie: cookieHeader(jar) },
      body: "{}",
    });

    const problem =
      statusProblem(ended, 200, base) ??
      (jsonOf(ended)?.ok === true ? null : "did not report ok");

    if (problem) {
      failures.push(
        `sign-in: /api/auth/signout ${problem}; the test session may still be open`,
      );
    }
  }

  return failures;
}

async function checkSignIn({ ask, base, credentials }) {
  const problem = pageProblem(await ask(base, "/login"), base);

  if (problem) {
    return {
      origin: base.origin,
      proof: "none",
      failures: [`sign-in: /login ${problem}`],
    };
  }

  if (!credentials) {
    return { origin: base.origin, proof: "login-screen", failures: [] };
  }

  const failures = await proveSignIn({ ask, base, credentials });

  return {
    origin: base.origin,
    proof: failures.length === 0 ? "signed-in" : "login-screen",
    failures,
  };
}

async function checkWebsite({ ask, site, sitePath, projectRef }) {
  const cookie = sessionCookies(projectRef);

  const page = async (label, headers) => {
    const answer = await ask(site, sitePath, { headers });

    const problem =
      pageProblem(answer, site) ??
      (answer.cookies.length > 0 ? "set a cookie" : null);

    return problem && `website: GET ${sitePath}${label} ${problem}`;
  };

  const refusal = async ({ method, path }) => {
    const answer = await ask(site, path, {
      method,
      headers: {
        cookie,
        ...(method === "POST" && { "content-type": "application/json" }),
      },
      ...(method === "POST" && { body: "{}" }),
    });

    const problem = refusalProblem(answer, site);

    return problem && `website: ${method} ${path} ${problem}`;
  };

  const found = await Promise.all([
    page("", {}),
    page(" with session cookies", { cookie }),
    ...SITE_REFUSALS.map(refusal),
  ]);

  return {
    origin: site.origin,
    asked: found.length,
    failures: found.filter((line) => line !== null),
  };
}

export async function runDomainReleaseCheck(options) {
  const {
    siteUrl,
    sitePath = "/",
    coreUrls,
    pathPrefixes = {},
    bypassSecrets = {},
    credentials = null,
    requireSignIn = false,
    sha,
    projectRef,
    serveUnderPaths = false,
    allowLoopback = false,
    request = fetch,
    timeoutMs = REQUEST_TIMEOUT_MS,
    budgetMs = CHECK_BUDGET_MS,
  } = options;

  const site = websiteUrl(siteUrl, allowLoopback);

  const core = Object.fromEntries(
    ["admin", "donor", "missionary"].map((app) => [
      app,
      coreUrl(app, coreUrls[app], allowLoopback),
    ]),
  );

  const signsIn = assertInputs({
    site,
    sitePath,
    core,
    bypassSecrets,
    credentials,
    requireSignIn,
    sha,
    projectRef,
  });

  const ask = createAsker({
    request,
    timeoutMs,
    deadline: Date.now() + budgetMs,
  });

  const [health, signIn, website] = await Promise.all([
    Promise.all(
      Object.entries(core).map(([app, base]) => {
        const pathPrefix = pathPrefixes[app] ?? "";

        return checkHealth({
          ask,
          app,
          base,
          healthBase: serveUnderPaths && pathPrefix ? core.donor : base,
          pathPrefix,
          bypassSecret: bypassSecrets[app],
          expected: { sha, projectRef, serveUnderPaths },
        });
      }),
    ),
    checkSignIn({
      ask,
      base: core.donor,
      credentials: signsIn ? credentials : null,
    }),
    checkWebsite({ ask, site, sitePath, projectRef }),
  ]);

  const failures = [
    ...health.flatMap((item) => item.failures),
    ...signIn.failures,
    ...website.failures,
  ];

  return { passed: failures.length === 0, health, signIn, website, failures };
}

export function readCheckDomainsArguments(args) {
  let values;

  try {
    ({ values } = parseArgs({
      args,
      options: {
        "site-url": { type: "string" },
        "site-path": { type: "string" },
        "require-sign-in": { type: "boolean" },
      },
    }));
  } catch {
    throw new Error(CHECK_DOMAINS_USAGE);
  }

  if (!values["site-url"]) {
    throw new Error(CHECK_DOMAINS_USAGE);
  }

  return {
    siteUrl: values["site-url"],
    sitePath: values["site-path"] ?? "/",
    requireSignIn: values["require-sign-in"] ?? false,
  };
}

const SIGN_IN_WORDS = Object.freeze({
  "signed-in": "signed in, was recognized and signed out",
  "login-screen": "the login screen answers; no sign-in was tried",
});

export function describeVerdict({ health, signIn, website }) {
  return [
    ...health
      .filter(({ failures }) => failures.length === 0)
      .map(({ app, detail }) => `${app}: health passed (${detail}).`),
    ...(signIn.failures.length === 0
      ? [`sign-in: ${SIGN_IN_WORDS[signIn.proof]}.`]
      : []),
    ...(website.failures.length === 0
      ? [
          `website: ${website.origin} serves its public page and refuses sign-in (${website.asked} requests).`,
        ]
      : []),
  ];
}
