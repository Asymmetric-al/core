import { z } from "zod";

import { LOOPBACK_DATABASE_HOSTS } from "../../../packages/env/src/database-url.mjs";

export interface FileStore {
  read: (
    key: string,
  ) => Promise<{ bytes: Uint8Array; contentType: string } | null>;
  write: (key: string, bytes: Uint8Array, contentType: string) => Promise<void>;
  remove: (key: string) => Promise<void>;
  list: (prefix: string) => Promise<Map<string, number>>;
}

interface S3Page {
  isTruncated?: boolean;
  nextContinuationToken?: string;
  contents?: { key: string; size?: number }[];
}

export interface S3ClientLike {
  list: (options: {
    prefix: string;
    continuationToken?: string;
  }) => Promise<S3Page>;
  presign: (
    key: string,
    options: { method: "GET" | "PUT" | "DELETE"; expiresIn: number },
  ) => string;
}

interface S3Settings {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}

const bunRuntime = z.object({
  Bun: z.object({
    S3Client: z.custom<new (settings: S3Settings) => S3ClientLike>(
      (value) => value !== undefined,
    ),
  }),
});

export function openS3Client(settings: S3Settings) {
  const runtime = bunRuntime.safeParse(globalThis);

  if (!runtime.success) {
    throw new Error("Run this script with Bun: it uses Bun's S3 client.");
  }

  return new runtime.data.Bun.S3Client(settings);
}

const SIGNED_FOR_SECONDS = 900;

function refuseRedirect(status: number) {
  if (status >= 300 && status < 400) {
    throw new Error(
      "The store sent a request on to another address, which this script never follows.",
    );
  }
}

export function createS3Store(
  client: S3ClientLike,
  bucketAddress: string,
  send: typeof fetch = fetch,
): FileStore {
  const ask = async (
    method: "GET" | "PUT" | "DELETE",
    key: string,
    content?: Pick<RequestInit, "body" | "headers">,
  ) => {
    const address = client.presign(key, {
      method,
      expiresIn: SIGNED_FOR_SECONDS,
    });

    const answer = await send(address, {
      method,
      redirect: "manual",
      ...content,
    });

    refuseRedirect(answer.status);

    if (answer.ok) {
      return answer;
    }

    const [, code = "no reason"] =
      /<Code>(\w+)<\/Code>/.exec(await answer.text()) ?? [];

    if (answer.status === 404 && code === "NoSuchKey") {
      return null;
    }

    throw new Error(
      `The store refused a ${method} with ${answer.status}, ${code}.`,
    );
  };

  const listPage = async (options: Parameters<S3ClientLike["list"]>[0]) => {
    const unsigned = await send(`${bucketAddress}/?list-type=2`, {
      redirect: "manual",
    });

    await unsigned.body?.cancel();
    refuseRedirect(unsigned.status);

    return await client.list(options);
  };

  return {
    async read(key) {
      const answer = await ask("GET", key);

      return (
        answer && {
          bytes: new Uint8Array(await answer.arrayBuffer()),
          contentType:
            answer.headers.get("content-type") ?? "application/octet-stream",
        }
      );
    },
    async write(key, bytes, contentType) {
      const answer = await ask("PUT", key, {
        body: new Uint8Array(bytes),
        headers: { "content-type": contentType },
      });

      if (answer === null) {
        throw new Error("The store has no place for the file.");
      }
    },
    async remove(key) {
      await ask("DELETE", key);
    },
    async list(prefix) {
      const found = new Map<string, number>();
      let page = await listPage({ prefix });
      let token: string | undefined;

      for (;;) {
        for (const { key, size } of page.contents ?? []) {
          if (size === undefined) {
            throw new Error("A listing gave a file without its size.");
          }

          found.set(key, size);
        }

        if (!page.isTruncated) {
          return found;
        }

        const next = page.nextContinuationToken;

        if (!next || next === token) {
          throw new Error("A listing broke off before its end.");
        }

        token = next;
        page = await listPage({ prefix, continuationToken: next });
      }
    },
  };
}

function isLoopbackAddress(address: string) {
  const url = URL.canParse(address) ? new URL(address) : null;

  return (
    url !== null &&
    ["http:", "https:"].includes(url.protocol) &&
    LOOPBACK_DATABASE_HOSTS.some((host) => host === url.hostname) &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === ""
  );
}

export function loopbackEndpoint(option: string, address: string) {
  if (!isLoopbackAddress(address)) {
    throw new Error(
      `${option} must be the address of an S3 endpoint on this machine, without a login in it.`,
    );
  }

  return address;
}

const PROXY_VARIABLES = [
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "ALL_PROXY",
  "all_proxy",
];

export function assertNoOutsideProxy(env: Record<string, string | undefined>) {
  for (const name of PROXY_VARIABLES) {
    const address = env[name];

    if (address && !isLoopbackAddress(address)) {
      throw new Error(
        `${name} would send the files through another machine. Unset it for this command.`,
      );
    }
  }
}
