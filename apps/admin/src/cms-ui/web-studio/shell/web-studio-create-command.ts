import { WEB_STUDIO_API_PATH } from "@asym/auth/web-studio";
import { z } from "zod";

import {
  WEB_STUDIO_SAVE_KEY_HEADER,
  WEB_STUDIO_ACKNOWLEDGED_AT_HEADER,
} from "../../../cms/save-key";
import { WEB_STUDIO_LOADED_AT_HEADER } from "../../../cms/stale-document";

export const TEMPLATE = "/web-studio/create-from-template";
const DELAYS = [0, 500, 1000, 2000, 4000, 5000];

const documentSchema = z.object({
  id: z.guid(),
  updatedAt: z.iso.datetime({ offset: true }),
});

const saved = z.object({ doc: documentSchema });

const fromTemplate = z.object({
  id: z.guid(),
  collectionSlug: z.literal("pages"),
});

export type DocumentTime = z.infer<typeof documentSchema>;

type Deliver = (request: Request) => Promise<Response>;

export type Submission = {
  request: Request;
  scope: string;
  deliver: Deliver;
  isOpen?: () => boolean;
};

export type Command = { request: Request; text: string };

export function endpoint(request: Request) {
  const path = new URL(request.url).pathname.replace(/\/$/, "");

  return path.endsWith(TEMPLATE)
    ? TEMPLATE
    : (path.split(WEB_STUDIO_API_PATH).at(-1) ?? path);
}

export async function content(request: Request) {
  const copy = request.clone();

  if (copy.headers.get("content-type")?.startsWith("multipart/form-data")) {
    const form = await copy.formData();

    return z.string().catch("").parse(form.get("_payload"));
  }

  return await copy.text();
}

export async function commandFor(
  request: Request,
  text: string,
  created: DocumentTime | null,
): Promise<Command> {
  const headers = new Headers(request.headers);
  headers.set(WEB_STUDIO_SAVE_KEY_HEADER, crypto.randomUUID());

  if (!created) {
    return { request: new Request(request.clone(), { headers }), text };
  }

  const address = new URL(request.url);

  if (
    /\/pages\/[^/]+\/duplicate\/?$/.test(address.pathname) &&
    !address.searchParams.has("draft")
  ) {
    address.searchParams.set("draft", "true");
  }

  address.pathname = address.pathname.replace(
    /(\/[^/]+\/duplicate)?\/?$/,
    `/${created.id}`,
  );
  headers.set(WEB_STUDIO_LOADED_AT_HEADER, created.updatedAt);

  const patch = new Request(address, {
    method: "PATCH",
    credentials: request.credentials,
    headers,
    body: await request.clone().blob(),
  });

  return { request: patch, text };
}

async function attempt(
  { request }: Command,
  submission: Submission,
  signal: AbortSignal,
) {
  const response = await submission.deliver(
    new Request(request.clone(), { signal }),
  );

  if (response.status >= 500) {
    return null;
  }

  if (!response.ok || submission.isOpen?.() === false) {
    return { response, doc: null };
  }

  const json: unknown = await response.clone().json();

  if (endpoint(request) === TEMPLATE) {
    fromTemplate.parse(json);

    return { response, doc: null };
  }

  const { doc } = saved.parse(json);
  const stamp = response.headers.get(WEB_STUDIO_ACKNOWLEDGED_AT_HEADER);

  return {
    response,
    doc:
      stamp === null
        ? doc
        : documentSchema.parse({ id: doc.id, updatedAt: stamp }),
  };
}

export async function confirm(
  command: Command,
  submission: Submission,
  closed: AbortSignal,
  deadline: number,
) {
  for (const delay of DELAYS) {
    if (Date.now() + delay > deadline) {
      break;
    }

    if (delay) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delay);
      });
    }

    if (
      closed.aborted ||
      Date.now() > deadline ||
      (delay > 0 && submission.isOpen?.() === false)
    ) {
      break;
    }

    const limit = new AbortController();
    const signal = AbortSignal.any([closed, limit.signal]);
    const timer = setTimeout(() => limit.abort(), 10_000);

    const stopped = new Promise<null>((resolve) => {
      signal.addEventListener("abort", () => resolve(null), { once: true });
    });

    const answer = await Promise.race([
      attempt(command, submission, signal),
      stopped,
    ]).catch(() => null);

    clearTimeout(timer);

    if (answer) {
      return answer;
    }
  }

  return null;
}
