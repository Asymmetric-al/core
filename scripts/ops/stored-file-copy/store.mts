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
  stat: (key: string) => Promise<{ type: string }>;
  file: (key: string) => { bytes: () => Promise<Uint8Array> };
  write: (
    key: string,
    bytes: Uint8Array,
    options: { type: string },
  ) => Promise<number>;
  delete: (key: string) => Promise<void>;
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

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "NoSuchKey";

export function createS3Store(client: S3ClientLike): FileStore {
  return {
    async read(key) {
      try {
        const bytes = await client.file(key).bytes();
        const { type } = await client.stat(key);

        return { bytes, contentType: type };
      } catch (error) {
        if (isMissing(error)) {
          return null;
        }

        throw error;
      }
    },
    async write(key, bytes, contentType) {
      await client.write(key, bytes, { type: contentType });
    },
    async remove(key) {
      await client.delete(key);
    },
    async list(prefix) {
      const found = new Map<string, number>();
      let page = await client.list({ prefix });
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
        page = await client.list({ prefix, continuationToken: next });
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
