import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";

const FAKES = new Map([
  ["api.stripe.com", "stripe"],
  ["api.docraptor.com", "docraptor"],
  ["challenges.cloudflare.com", "turnstile"],
]);

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)$|\.localhost$/;

const fakeOrigin = new URL(process.env.ONE_GIFT_PROVIDERS_URL ?? "");

if (!LOOPBACK.test(fakeOrigin.hostname)) {
  throw new Error("The fake providers must be on this machine.");
}

function refused(hostname) {
  return Object.assign(
    new Error(`The one-gift journey refuses a request to ${hostname}.`),
    { code: "ECONNREFUSED" },
  );
}

const realFetch = globalThis.fetch;

const reroutedFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));

  if (!/^https?:$/.test(url.protocol) || LOOPBACK.test(url.hostname)) {
    return await realFetch(input, init);
  }

  const fake = FAKES.get(url.hostname);

  if (!fake) {
    throw refused(url.hostname);
  }

  const target = new URL(`/${fake}${url.pathname}${url.search}`, fakeOrigin);

  return input instanceof Request
    ? await realFetch(new Request(target, input), init)
    : await realFetch(target, init);
};

globalThis.fetch = Object.assign(reroutedFetch, realFetch);

const realHttpsRequest = https.request;

https.request = (...args) => {
  const [first, second] = args;
  const address = first instanceof URL || typeof first === "string";
  const given = address ? new URL(String(first)) : null;
  const options = { ...(address ? second : first) };
  const callback = args.findLast((arg) => typeof arg === "function");

  const hostname = (
    options.hostname ??
    options.host ??
    given?.hostname ??
    "localhost"
  ).replace(/:\d+$/, "");

  if (LOOPBACK.test(hostname)) {
    return realHttpsRequest(...args);
  }

  const fake = FAKES.get(hostname);

  if (!fake) {
    throw refused(hostname);
  }

  const path =
    options.path ?? (given ? `${given.pathname}${given.search}` : "/");

  const request = http.request(
    {
      method: options.method,
      headers: options.headers,
      timeout: options.timeout,
      signal: options.signal,
      hostname: fakeOrigin.hostname,
      port: fakeOrigin.port,
      path: `/${fake}${path}`,
    },
    callback,
  );

  request.once("socket", (socket) => {
    socket.once("connect", () => socket.emit("secureConnect"));
  });

  return request;
};

https.get = (...args) => {
  const request = https.request(...args);
  request.end();

  return request;
};

syncBuiltinESMExports();
