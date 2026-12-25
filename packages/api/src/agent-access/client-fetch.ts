import { Resolver } from "node:dns/promises";
import https from "node:https";

import {
  createNodeDnsPort,
  makePinnedLookup,
  resolvePinnedPublicAddress,
} from "../domains/ports";
import { parseClientAddress } from "./client-address";
import { parseClientDocument } from "./client-document";
import { redirectMatches } from "./redirects";

import type { ClientAddress } from "./client-address";
import type { AgentClient } from "./client-document";
import type { AuthorizeRequest } from "./requests";
import type {
  ProbeHttpsRequestFn,
  ProbeLookupFn,
  ResolvedAddress,
} from "../domains/ports";
import type { IncomingMessage } from "node:http";

const DEADLINE_MS = 3000;
const MAX_BYTES = 5 * 1024;
const JSON_TYPE = /^application\/(?:[\w!#$&^.-]+\+)?json$/i;

export interface ClientFetchPorts {
  lookup: ProbeLookupFn;
  request: ProbeHttpsRequestFn;
}

export type ClientDocumentAnswer =
  | { ok: true; client: AgentClient }
  | { ok: false; reason: "address" | "unreadable" | "document" | "redirect" };

function isPlainJson(answer: IncomingMessage): boolean {
  const type = answer.headers["content-type"]?.split(";", 1)[0]?.trim() ?? "";

  return (
    answer.statusCode === 200 &&
    JSON_TYPE.test(type) &&
    answer.headers["content-encoding"] === undefined
  );
}

async function readBytes(
  address: ClientAddress,
  target: ResolvedAddress,
  request: ProbeHttpsRequestFn,
  timeLeft: number,
): Promise<Buffer | null> {
  return await new Promise((resolve) => {
    const finish = (bytes: Buffer | null) => {
      clearTimeout(timer);
      resolve(bytes);
      sent.destroy();
    };

    const sent = request(
      {
        protocol: "https:",
        hostname: address.host,
        port: 443,
        path: address.path,
        method: "GET",
        agent: false,
        lookup: makePinnedLookup(target),
        servername: address.host,
        rejectUnauthorized: true,
        headers: {
          accept: "application/json",
          "accept-encoding": "identity",
          "user-agent": "client-metadata-reader",
        },
      },
      (answer) => {
        if (!isPlainJson(answer)) {
          finish(null);

          return;
        }

        const chunks: Buffer[] = [];
        let size = 0;

        answer.on("data", (chunk: Buffer) => {
          size += chunk.length;
          chunks.push(chunk);

          if (size > MAX_BYTES) {
            finish(null);
          }
        });
        answer.on("end", () => finish(Buffer.concat(chunks)));
        answer.on("error", () => finish(null));
      },
    );

    const timer = setTimeout(() => finish(null), timeLeft);

    sent.on("error", () => finish(null));
    sent.on("close", () => finish(null));
    sent.end();
  });
}

export async function lookUpClientHost(
  host: string,
): Promise<ResolvedAddress[]> {
  const resolver = new Resolver({ timeout: 1000, tries: 2 });
  const timer = setTimeout(() => resolver.cancel(), DEADLINE_MS);

  const dns = createNodeDnsPort({
    resolve4: (name) => resolver.resolve4(name),
    resolve6: (name) => resolver.resolve6(name),
    resolveCname: async () => [],
  });

  try {
    const { a, aaaa } = await dns.resolveAddress(host);

    return [
      ...a.map((address) => ({ address, family: 4 as const })),
      ...aaaa.map((address) => ({ address, family: 6 as const })),
    ];
  } finally {
    clearTimeout(timer);
    resolver.cancel();
  }
}

const PORTS: ClientFetchPorts = {
  lookup: lookUpClientHost,
  request: https.request,
};

export async function readClientDocument(
  asked: Pick<AuthorizeRequest, "clientId" | "redirectUri">,
  ports = PORTS,
): Promise<ClientDocumentAnswer> {
  const deadline = performance.now() + DEADLINE_MS;
  const address = parseClientAddress(asked.clientId);

  if (!address) {
    return { ok: false, reason: "address" };
  }

  const resolved = await resolvePinnedPublicAddress(
    address.host,
    ports.lookup,
    DEADLINE_MS,
  );

  const bytes = resolved.ok
    ? await readBytes(
        address,
        resolved.target,
        ports.request,
        deadline - performance.now(),
      )
    : null;

  if (!bytes) {
    return { ok: false, reason: "unreadable" };
  }

  const client = parseClientDocument(asked.clientId, bytes);

  if (!client) {
    return { ok: false, reason: "document" };
  }

  return redirectMatches(client.redirectUris, asked.redirectUri)
    ? { ok: true, client }
    : { ok: false, reason: "redirect" };
}
