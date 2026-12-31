import { execFileSync } from "node:child_process";
import { Resolver } from "node:dns/promises";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";

import {
  afterAll,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import {
  lookUpClientHost,
  readClientDocument,
} from "../../../../../packages/api/src/agent-access/client-fetch";
import type {
  ProbeHttpsRequestFn,
  ProbeLookupFn,
  ResolvedAddress,
} from "../../../../../packages/api/src/domains/ports";
import { allowUnitLoopback } from "../../../../setup/unit-network.mjs";

import type { LookupAddress } from "node:dns";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RequestOptions, Server } from "node:https";
import type { TLSSocket } from "node:tls";

const portSchema = z.object({ port: z.number() });
const HOST = "agent.example.org";
const OTHER = "other.example.org";
const CLIENT = `https://${HOST}/oauth/client.json?v=1`;
const REDIRECT = "https://agent.example.org/callback";
const ASKED = { clientId: CLIENT, redirectUri: REDIRECT };
const PUBLIC: ResolvedAddress = { address: "93.184.216.34", family: 4 };

const document = {
  client_id: CLIENT,
  client_name: "Agent",
  redirect_uris: [REDIRECT],
};

type Answer = (request: IncomingMessage, response: ServerResponse) => void;

interface Local {
  server: Server;
  port: number;
  connections: number;
  names: string[];
  requests: IncomingMessage[];
}

let folder: string;
let local: Local;
let wrongName: Local;
let answer: Answer;

function certificate(name: string) {
  const key = path.join(folder, `${name}.key`);
  const cert = path.join(folder, `${name}.crt`);

  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-days",
      "2",
      "-subj",
      `/CN=${name}`,
      "-addext",
      `subjectAltName=DNS:${name}`,
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );

  return { key: readFileSync(key), cert: readFileSync(cert) };
}

async function serve(name: string): Promise<Local> {
  const server = https.createServer(certificate(name), (request, response) => {
    made.requests.push(request);
    answer(request, response);
  });

  const made: Local = {
    server,
    port: 0,
    connections: 0,
    names: [],
    requests: [],
  };

  server.on("connection", () => {
    made.connections += 1;
  });
  server.on("secureConnection", (socket: TLSSocket) => {
    made.names.push(String(socket.servername));
  });
  server.on("tlsClientError", () => {});
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  made.port = portSchema.parse(server.address()).port;

  return made;
}

function json(value: unknown, headers: Record<string, string> = {}): Answer {
  return (_request, response) => {
    response.writeHead(200, { "content-type": "application/json", ...headers });
    response.end(JSON.stringify(value));
  };
}

function pinnedBy(options: RequestOptions) {
  return new Promise<LookupAddress[] | string>((resolve) => {
    assert.exists(options.lookup);
    options.lookup(HOST, { all: true }, (_error, found) => resolve(found));
  });
}

function through(target: Local, name = HOST) {
  const seen: RequestOptions[] = [];

  const request: ProbeHttpsRequestFn = (options, onAnswer) => {
    seen.push(options);

    return https.request(
      {
        ...options,
        hostname: "127.0.0.1",
        port: target.port,
        ca: readFileSync(path.join(folder, `${name}.crt`)),
      },
      onAnswer,
    );
  };

  return { request, seen };
}

const publicLookup: ProbeLookupFn = async () => [PUBLIC];

async function read(clientId = CLIENT, lookup = publicLookup) {
  return await readClientDocument(
    { ...ASKED, clientId },
    {
      lookup,
      request: through(local).request,
    },
  );
}

beforeAll(async () => {
  folder = mkdtempSync(path.join(tmpdir(), "al2898-"));
  local = await serve(HOST);
  wrongName = await serve(OTHER);
});

beforeEach(() => {
  vi.restoreAllMocks();
  allowUnitLoopback(`https://127.0.0.1:${local.port}`);
  allowUnitLoopback(`https://127.0.0.1:${wrongName.port}`);
  answer = json(document);

  for (const target of [local, wrongName]) {
    target.connections = 0;
    target.names = [];
    target.requests = [];
  }
});

afterAll(async () => {
  await Promise.all(
    [local, wrongName].map(
      ({ server }) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    ),
  );
  rmSync(folder, { recursive: true });
});

describe("reading a program's document", () => {
  it("asks the checked address, under the right name, and sends only these headers", async () => {
    const { request, seen } = through(local);
    const lookup = vi.fn<ProbeLookupFn>(publicLookup);

    await expect(
      readClientDocument(ASKED, { lookup, request }),
    ).resolves.toEqual({
      ok: true,
      client: {
        clientId: CLIENT,
        host: HOST,
        name: "Agent",
        redirectUris: [REDIRECT],
      },
    });
    expect(lookup.mock.calls).toEqual([[HOST]]);
    expect(seen).toHaveLength(1);
    assert.exists(seen[0]);
    expect(seen[0]).toMatchObject({
      hostname: HOST,
      port: 443,
      rejectUnauthorized: true,
    });
    await expect(pinnedBy(seen[0])).resolves.toEqual([PUBLIC]);
    expect(local.names).toEqual([HOST]);
    expect(local.requests[0]?.method).toBe("GET");
    expect(local.requests[0]?.url).toBe("/oauth/client.json?v=1");
    expect(local.requests[0]?.headers).toEqual({
      host: `127.0.0.1:${local.port}`,
      accept: "application/json",
      "accept-encoding": "identity",
      "user-agent": "client-metadata-reader",
      connection: "close",
    });
  });

  it("tells the program's server nothing of Core's own traces while Sentry runs", async () => {
    vi.stubEnv("SENTRY_DSN", "https://public@example.invalid/1");
    vi.stubEnv("NODE_ENV", "development");
    const Sentry = await import("@sentry/nextjs");
    await import("../../../../../apps/admin/sentry.server.config");
    const client = Sentry.getClient();
    const transport = client?.getTransport();
    assert.exists(client);
    assert.exists(transport);
    vi.spyOn(transport, "send").mockResolvedValue({});

    const headersOf = async (clientId: string) => {
      answer = json({ ...document, client_id: clientId });

      const { ok } = await Sentry.startSpan(
        { name: "connect" },
        async () => await read(clientId),
      );

      expect(ok).toBe(true);

      return Object.keys(local.requests.at(-1)?.headers ?? {});
    };

    try {
      expect((await headersOf(CLIENT)).toSorted()).toEqual([
        "accept",
        "accept-encoding",
        "connection",
        "host",
        "user-agent",
      ]);

      client.getOptions().tracePropagationTargets = ["127.0.0.1"];
      const told = await headersOf(`https://${HOST}/other.json`);
      expect(told).toEqual(expect.arrayContaining(["sentry-trace", "baggage"]));
    } finally {
      await Sentry.close(1);
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ["loopback", "127.0.0.1", 4],
    ["every address of the machine", "0.0.0.0", 4],
    ["a private network", "10.0.0.5", 4],
    ["the metadata address", "169.254.169.254", 4],
    ["a carrier's network", "100.64.0.1", 4],
    ["IPv6 loopback", "::1", 6],
    ["no IPv6 address", "::", 6],
    ["mapped loopback", "::ffff:127.0.0.1", 6],
    ["mapped loopback in hexadecimal", "::ffff:7f00:1", 6],
    ["the mapped metadata address", "::ffff:169.254.169.254", 6],
    ["loopback through NAT64", "64:ff9b::7f00:1", 6],
    ["loopback through 6to4", "2002:7f00:1::", 6],
    ["IPv6 link-local", "fe80::1", 6],
    ["the IPv6 metadata address", "fd00:ec2::254", 6],
  ] as const)("never connects to %s", async (_name, address, family) => {
    const { request, seen } = through(local);
    const inside: ResolvedAddress = { address, family };

    for (const found of [[inside], [PUBLIC, inside], [inside, PUBLIC]]) {
      await expect(
        readClientDocument(ASKED, { lookup: async () => found, request }),
      ).resolves.toEqual({ ok: false, reason: "unreadable" });
    }

    expect(seen).toHaveLength(0);
    expect(local.connections).toBe(0);
  });

  it("connects to the address it checked when the name then changes", async () => {
    const lookup = vi
      .fn<ProbeLookupFn>()
      .mockResolvedValueOnce([PUBLIC])
      .mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);

    const { request, seen } = through(local);

    await expect(
      readClientDocument(ASKED, { lookup, request }),
    ).resolves.toMatchObject({ ok: true });
    expect(lookup).toHaveBeenCalledOnce();
    assert.exists(seen[0]);
    await expect(pinnedBy(seen[0])).resolves.toEqual([PUBLIC]);
  });

  it.each([
    "https://127.0.0.1/client",
    "https://[::ffff:127.0.0.1]/client",
    `https://${HOST}:8443/client`,
    `http://${HOST}/client`,
    "asym",
  ])("asks nobody for %s", async (clientId) => {
    const lookup = vi.fn<ProbeLookupFn>(publicLookup);

    await expect(read(clientId, lookup)).resolves.toEqual({
      ok: false,
      reason: "address",
    });
    expect(lookup).not.toHaveBeenCalled();
    expect(local.connections).toBe(0);
  });

  it("refuses a server that can't prove the name", async () => {
    const { request } = through(wrongName, OTHER);

    await expect(
      readClientDocument(ASKED, { lookup: publicLookup, request }),
    ).resolves.toEqual({ ok: false, reason: "unreadable" });
    expect(wrongName.connections).toBe(1);
    expect(wrongName.requests).toHaveLength(0);
  });

  it.each([301, 302, 303, 307, 308])(
    "follows no redirect (%i)",
    async (status) => {
      answer = (request, response) => {
        if (request.url === "/inside") {
          json(document)(request, response);

          return;
        }

        response.writeHead(status, {
          location: "/inside",
          "content-type": "application/json",
        });
        response.end(JSON.stringify(document));
      };

      await expect(read()).resolves.toEqual({
        ok: false,
        reason: "unreadable",
      });
      expect(local.requests).toHaveLength(1);
    },
  );

  it.each([201, 203, 206, 404, 500])(
    "refuses the status %i",
    async (status) => {
      answer = (_request, response) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(document));
      };

      await expect(read()).resolves.toEqual({
        ok: false,
        reason: "unreadable",
      });
    },
  );

  it.each([
    ["application/json; charset=utf-8", true],
    ["Application/JSON", true],
    ["application/client-metadata+json", true],
    ["text/html", false],
    ["text/plain", false],
    ["text/json", false],
    ["application/jsonp", false],
    ["application/json, text/html", false],
    ["", false],
  ])("reads the content type %j: %s", async (type, good) => {
    answer = json(document, { "content-type": type });

    await expect(read()).resolves.toMatchObject({ ok: good });
  });

  it.each(["gzip", "br", "deflate", "gzip, identity"])(
    "refuses an answer compressed with %s",
    async (encoding) => {
      answer = (_request, response) => {
        response.writeHead(200, {
          "content-type": "application/json",
          "content-encoding": encoding,
        });
        response.end(gzipSync(JSON.stringify(document)));
      };

      await expect(read()).resolves.toEqual({
        ok: false,
        reason: "unreadable",
      });
    },
  );

  it("never unpacks a small answer that grows", async () => {
    answer = (_request, response) => {
      response.writeHead(200, {
        "content-type": "application/json",
        "content-encoding": "gzip",
      });
      response.end(gzipSync(Buffer.alloc(3 * 1024 * 1024, 32)));
    };

    await expect(read()).resolves.toEqual({ ok: false, reason: "unreadable" });
  });

  it("takes 5 KB and not one byte more", async () => {
    const text = JSON.stringify(document);

    for (const [size, good] of [
      [5120, true],
      [5121, false],
    ] as const) {
      answer = (_request, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.write(text);
        response.end(" ".repeat(size - text.length));
      };

      await expect(read(), String(size)).resolves.toMatchObject({ ok: good });
    }
  });

  it("hangs up on an answer without an end", async () => {
    let closed = false;
    const started = performance.now();

    answer = (_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });

      const timer = setInterval(() => {
        response.write(" ".repeat(1024));
      }, 5);

      response.on("close", () => {
        closed = true;
        clearInterval(timer);
      });
    };

    await expect(read()).resolves.toEqual({ ok: false, reason: "unreadable" });
    expect(performance.now() - started).toBeLessThan(2500);
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it("gives up after 3 seconds in all, however the time is spent", async () => {
    answer = (request, response) => {
      if (request.url === "/silent") {
        return;
      }

      response.writeHead(200, { "content-type": "application/json" });

      const timer = setInterval(() => {
        response.write(" ");
      }, 100);

      response.on("close", () => clearInterval(timer));
    };

    const lateLookup: ProbeLookupFn = async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 2000);
      });

      return [PUBLIC];
    };

    const deadLookup: ProbeLookupFn = () => new Promise(() => {});

    async function time(file: string, lookup: ProbeLookupFn) {
      const from = performance.now();
      const outcome = await read(`https://${HOST}/${file}`, lookup);

      return { outcome, spent: performance.now() - from };
    }

    const all = await Promise.all([
      time("silent", publicLookup),
      time("slow", publicLookup),
      time("slow", lateLookup),
      time("silent", deadLookup),
    ]);

    for (const { outcome, spent } of all) {
      expect(outcome).toEqual({ ok: false, reason: "unreadable" });
      expect(spent).toBeGreaterThan(2900);
      expect(spent).toBeLessThan(4500);
    }
  });

  it("refuses an answer that breaks off", async () => {
    answer = (_request, response) => {
      const text = JSON.stringify(document);
      response.writeHead(200, {
        "content-type": "application/json",
        "content-length": String(text.length + 10),
      });
      response.write(text, () => {
        response.destroy();
      });
    };

    await expect(read()).resolves.toEqual({ ok: false, reason: "unreadable" });
  });

  it("answers at once when the server hangs up or changes the protocol", async () => {
    const started = performance.now();

    answer = (request) => {
      request.socket.destroy();
    };

    await expect(read()).resolves.toEqual({ ok: false, reason: "unreadable" });

    answer = (request) => {
      request.socket.end(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n",
      );
    };

    await expect(read()).resolves.toEqual({ ok: false, reason: "unreadable" });
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("tells a wrong document from one it can't read", async () => {
    for (const wrong of [
      { ...document, client_id: `${CLIENT}2` },
      { ...document, client_name: "" },
      [],
      "text",
    ]) {
      answer = json(wrong);
      await expect(read()).resolves.toEqual({ ok: false, reason: "document" });
    }

    for (const text of ["", "{", Buffer.from([0x22, 0xff, 0x22])]) {
      answer = (_request, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(text);
      };

      await expect(read()).resolves.toEqual({ ok: false, reason: "document" });
    }
  });

  it("refuses a name that leads nowhere or can't be asked", async () => {
    await expect(read(CLIENT, async () => [])).resolves.toEqual({
      ok: false,
      reason: "unreadable",
    });
    await expect(
      read(CLIENT, async () => {
        throw new Error("SERVFAIL");
      }),
    ).resolves.toEqual({ ok: false, reason: "unreadable" });
    expect(local.connections).toBe(0);
  });

  it("answers only a program that lists the asked redirect", async () => {
    const { request } = through(local);

    await expect(
      readClientDocument(
        { clientId: CLIENT, redirectUri: "https://evil.example/callback" },
        { lookup: publicLookup, request },
      ),
    ).resolves.toEqual({ ok: false, reason: "redirect" });
  });

  it.each([
    ["a redirect", 302, "application/json", false],
    ["another type", 200, "text/html", false],
    ["a document that never ends", 200, "application/json", true],
  ])("closes the connection after %s", async (_name, status, type, waits) => {
    let closed = false;
    const started = performance.now();

    answer = (_request, response) => {
      response.on("close", () => {
        closed = true;
      });
      response.writeHead(status, { "content-type": type });
      response.write("{");
    };

    await expect(read()).resolves.toEqual({
      ok: false,
      reason: "unreadable",
    });
    expect(performance.now() - started > 2900).toBe(waits);
    await vi.waitFor(() => expect(closed).toBe(true));
  });
});

function noRecord(code: string) {
  return Object.assign(new Error(code), { code });
}

describe("looking up a program's name", () => {
  it("asks for both families and puts IPv4 first", async () => {
    vi.spyOn(Resolver.prototype, "resolve4").mockResolvedValue(["192.0.2.1"]);
    vi.spyOn(Resolver.prototype, "resolve6").mockResolvedValue(["2001:db8::1"]);

    await expect(lookUpClientHost(HOST)).resolves.toEqual([
      { address: "192.0.2.1", family: 4 },
      { address: "2001:db8::1", family: 6 },
    ]);
  });

  it.each(["ENODATA", "ENOTFOUND"])(
    "takes %s of one family as no address there",
    async (code) => {
      const four = vi.spyOn(Resolver.prototype, "resolve4");
      const six = vi.spyOn(Resolver.prototype, "resolve6");

      four.mockResolvedValue(["192.0.2.1"]);
      six.mockRejectedValue(noRecord(code));
      await expect(lookUpClientHost(HOST)).resolves.toEqual([
        { address: "192.0.2.1", family: 4 },
      ]);

      four.mockRejectedValue(noRecord(code));
      six.mockResolvedValue(["2001:db8::1"]);
      await expect(lookUpClientHost(HOST)).resolves.toEqual([
        { address: "2001:db8::1", family: 6 },
      ]);
    },
  );

  it("fails when one family fails, and stops asking for the other", async () => {
    vi.spyOn(Resolver.prototype, "resolve4").mockReturnValue(
      new Promise(() => {}),
    );
    vi.spyOn(Resolver.prototype, "resolve6").mockRejectedValue(
      noRecord("ESERVFAIL"),
    );

    const cancel = vi.spyOn(Resolver.prototype, "cancel");

    await expect(lookUpClientHost(HOST)).rejects.toThrow("ESERVFAIL");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("is cancelled after 3 seconds, each lookup on its own", async () => {
    const asked: Resolver[] = [];
    const cancelled: Resolver[] = [];

    function never(this: Resolver) {
      asked.push(this);

      return new Promise<string[]>(() => {});
    }

    vi.spyOn(Resolver.prototype, "resolve4").mockImplementation(never);
    vi.spyOn(Resolver.prototype, "resolve6").mockImplementation(never);
    vi.spyOn(Resolver.prototype, "cancel").mockImplementation(function cancel(
      this: Resolver,
    ) {
      cancelled.push(this);
    });

    const started = performance.now();

    await expect(
      Promise.all([readClientDocument(ASKED), readClientDocument(ASKED)]),
    ).resolves.toEqual([
      { ok: false, reason: "unreadable" },
      { ok: false, reason: "unreadable" },
    ]);
    expect(performance.now() - started).toBeLessThan(4500);
    await vi.waitFor(() => expect(new Set(cancelled).size).toBe(2));
    expect(new Set(cancelled)).toEqual(new Set(asked));
  });
});
