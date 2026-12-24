import { z } from "zod";

import { customMetadata } from "./metadata.mts";
import type { CustomMetadata } from "./metadata.mts";
import { refuseRedirect } from "./store.mts";

export interface TargetStore {
  requireBucket: () => Promise<void>;
  read: (key: string) => Promise<{
    size: number;
    metadata: CustomMetadata;
    bytes: Uint8Array | null;
  } | null>;
  write: (
    key: string,
    file: {
      bytes: Uint8Array;
      contentType: string;
      metadata: CustomMetadata;
      replace: boolean;
    },
  ) => Promise<"written" | "taken">;
}

const refusal = z.object({
  statusCode: z.coerce.string().optional(),
  error: z.string().optional(),
});

const description = z.object({
  size: z.number().int().nonnegative(),
  metadata: customMetadata,
});

const pathOf = (key: string) =>
  key.split("/").map(encodeURIComponent).join("/");

export function createTargetStore(
  {
    url,
    serviceKey,
    bucket,
  }: { url: string; serviceKey: string; bucket: string },
  send: typeof fetch = fetch,
): TargetStore {
  const ask = async (
    path: string,
    {
      headers,
      ...options
    }: {
      method?: string;
      body?: BodyInit;
      headers?: Record<string, string>;
    } = {},
  ) => {
    const answer = await send(`${url.replace(/\/+$/, "")}/storage/v1/${path}`, {
      ...options,
      redirect: "manual",
      headers: {
        ...headers,
        apikey: serviceKey,
        authorization: `Bearer ${serviceKey}`,
      },
    });

    refuseRedirect(answer.status);

    if (answer.ok) {
      return { answer };
    }

    const body: unknown = await answer.json().catch(() => null);
    const { data } = refusal.safeParse(body);

    return {
      status: Number(data?.statusCode ?? answer.status),
      reason: data?.error ?? "no reason",
    };
  };

  const refused = (
    what: string,
    { status, reason }: { status: number; reason: string },
  ) => new Error(`The Storage refused to ${what} with ${status}, ${reason}.`);

  return {
    async requireBucket() {
      const result = await ask(`bucket/${encodeURIComponent(bucket)}`);

      if (!result.answer) {
        throw refused(`show the bucket ${bucket}`, result);
      }

      await result.answer.body?.cancel();
    },
    async read(key) {
      const object = `${bucket}/${pathOf(key)}`;
      const info = await ask(`object/info/${object}`);

      if (!info.answer) {
        if (info.status === 404) {
          return null;
        }

        throw refused("describe a file", info);
      }

      const described = description.parse(await info.answer.json());
      const content = await ask(`object/authenticated/${object}`);

      if (content.answer) {
        return {
          ...described,
          bytes: new Uint8Array(await content.answer.arrayBuffer()),
        };
      }

      if (content.status === 404 || content.status === 500) {
        return { ...described, bytes: null };
      }

      throw refused("give a file", content);
    },
    async write(key, { bytes, contentType, metadata, replace }) {
      const result = await ask(`object/${bucket}/${pathOf(key)}`, {
        method: "POST",
        body: new Uint8Array(bytes),
        headers: {
          "content-type": contentType,
          "x-upsert": String(replace),
          ...(metadata && {
            "x-metadata": Buffer.from(JSON.stringify(metadata)).toString(
              "base64",
            ),
          }),
        },
      });

      if (!result.answer) {
        if (result.status === 409) {
          return "taken";
        }

        throw refused("take a file", result);
      }

      await result.answer.body?.cancel();

      return "written";
    },
  };
}
