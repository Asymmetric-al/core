import { LOOPBACK_DATABASE_HOSTS } from "../../../packages/env/src/database-url.mjs";
import { readListingPage } from "./listing.mts";
import { signedAddress } from "./signed-address.mts";
import type { S3Settings } from "./signed-address.mts";

export interface FileStore {
  read: (
    key: string,
  ) => Promise<
    { bytes: Uint8Array; contentType: string } | null | "unreadable"
  >;
  write: (key: string, bytes: Uint8Array, contentType: string) => Promise<void>;
  remove: (key: string) => Promise<void>;
  list: (prefix: string) => Promise<Map<string, number>>;
}

export function refuseRedirect(status: number) {
  if (status >= 300 && status < 400) {
    throw new Error(
      "The store sent a request on to another address, which this script never follows.",
    );
  }
}

export function createS3Store(
  { bucket, ...settings }: S3Settings & { bucket: string },
  send: typeof fetch = fetch,
): FileStore {
  const ask = async (
    method: "GET" | "PUT" | "DELETE",
    key: string,
    {
      query,
      ...content
    }: Pick<RequestInit, "body" | "headers"> & {
      query?: Record<string, string>;
    } = {},
  ) => {
    const answer = await send(
      signedAddress(settings, { method, path: `${bucket}/${key}`, query }),
      { method, redirect: "manual", ...content },
    );

    refuseRedirect(answer.status);

    if (answer.ok) {
      return { answer };
    }

    const [, code = "no reason"] =
      /<Code>(\w+)<\/Code>/.exec(await answer.text()) ?? [];

    return {
      status: answer.status,
      missing: answer.status === 404 && code === "NoSuchKey",
      error: new Error(
        `The store refused a ${method} with ${answer.status}, ${code}.`,
      ),
    };
  };

  return {
    async read(key) {
      const result = await ask("GET", key);

      if (result.answer) {
        return {
          bytes: new Uint8Array(await result.answer.arrayBuffer()),
          contentType:
            result.answer.headers.get("content-type") ??
            "application/octet-stream",
        };
      }

      if (result.missing) {
        return null;
      }

      if (result.status === 500) {
        return "unreadable";
      }

      throw result.error;
    },
    async write(key, bytes, contentType) {
      const result = await ask("PUT", key, {
        body: new Uint8Array(bytes),
        headers: { "content-type": contentType },
      });

      if (!result.answer) {
        throw result.error;
      }
    },
    async remove(key) {
      const result = await ask("DELETE", key);

      if (!result.answer && !result.missing) {
        throw result.error;
      }
    },
    async list(prefix) {
      const found = new Map<string, number>();
      let token: string | null = null;

      for (;;) {
        const result = await ask("GET", "", {
          query: {
            "list-type": "2",
            prefix,
            ...(token !== null && { "continuation-token": token }),
          },
        });

        if (!result.answer) {
          throw result.error;
        }

        const page = readListingPage(await result.answer.text());

        for (const { key, size } of page.files) {
          found.set(key, size);
        }

        if (page.next === null) {
          return found;
        }

        if (page.next === token) {
          throw new Error("A listing broke off before its end.");
        }

        token = page.next;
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
      `${option} must be an address on this machine, without a login in it.`,
    );
  }

  const { origin, pathname } = new URL(address);

  return `${origin}${pathname.replace(/\/+$/, "")}`;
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
