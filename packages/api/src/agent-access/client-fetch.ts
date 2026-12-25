import https from "node:https";

import {
  createNodeProbeLookup,
  makePinnedLookup,
  resolvePinnedPublicAddress,
} from "../domains/ports";
import { parseClientAddress } from "./client-address";
import { parseClientDocument } from "./client-document";

import type { ClientAddress } from "./client-address";
import type { AgentClient } from "./client-document";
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
  | { ok: false; reason: "address" | "unreadable" | "document" };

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

const PORTS: ClientFetchPorts = {
  lookup: createNodeProbeLookup(),
  request: https.request,
};

export async function readClientDocument(
  clientId: string,
  ports = PORTS,
): Promise<ClientDocumentAnswer> {
  const deadline = performance.now() + DEADLINE_MS;
  const address = parseClientAddress(clientId);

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

  const client = parseClientDocument(clientId, bytes);

  return client ? { ok: true, client } : { ok: false, reason: "document" };
}
