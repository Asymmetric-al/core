import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { WEB_STUDIO_API_PATH } from "@asym/auth/web-studio";
import { z } from "zod";

import { WEB_STUDIO_ACKNOWLEDGED_AT_HEADER } from "../../../cms/save-key";
import { nameSave, sendWithin } from "./web-studio-save-request";
import { saveRetryDelay } from "./web-studio-save-status";

export const TEMPLATE = "/web-studio/create-from-template";
const DELAYS = [0, 500, 1000, 2000, 4000, 5000];

const documentSchema = z.object({
  id: z.guid(),
  updatedAt: z.iso.datetime({ offset: true }),
});

const saved = z.looseObject({ doc: documentSchema.loose() });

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
  redirects?: boolean;
};

export type Command = { request: Request; text: string };

export function endpoint({ pathname }: URL) {
  const path = pathname.replace(/\/$/, "");

  return path.endsWith(TEMPLATE)
    ? TEMPLATE
    : (path.split(WEB_STUDIO_API_PATH).at(-1) ?? path);
}

export async function commandFor(
  request: Request,
  text: string,
  created: DocumentTime | null,
): Promise<Command> {
  if (!created) {
    return { request: nameSave(request.clone()), text };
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

  const patch = new Request(address, {
    method: "PATCH",
    credentials: request.credentials,
    headers: request.headers,
    body: await request.clone().blob(),
  });

  return { request: nameSave(patch, created.updatedAt), text };
}

async function attempt(request: Request, submission: Submission) {
  const response = await submission.deliver(request);

  const retryAfterMs = saveRetryDelay(response.status, response.headers);

  if (retryAfterMs !== null) {
    return { retryAfterMs, unknown: response.status >= 500 };
  }

  if (!response.ok || submission.isOpen?.() === false) {
    return { response, doc: null };
  }

  const json: unknown = await response.clone().json();

  if (endpoint(new URL(request.url)) === TEMPLATE) {
    fromTemplate.parse(json);

    return { response, doc: null };
  }

  const body = saved.parse(json);
  const { doc } = body;
  const stamp = response.headers.get(WEB_STUDIO_ACKNOWLEDGED_AT_HEADER);

  const headers = new Headers(response.headers);
  headers.delete("content-length");

  return {
    response: submission.redirects
      ? Response.json(
          { ...body, message: undefined },
          { status: response.status, headers },
        )
      : response,
    doc:
      stamp === null
        ? doc
        : documentSchema.parse({ id: doc.id, updatedAt: stamp }),
  };
}

function waitForRetry(delay: number, closed: AbortSignal) {
  return new Promise<void>((resolve) => {
    const stop = () => {
      clearTimeout(timer);
      closed.removeEventListener("abort", stop);
      resolve();
    };

    const timer = setTimeout(stop, delay);
    closed.addEventListener("abort", stop, { once: true });
  });
}

export async function confirm(
  command: Command,
  submission: Submission,
  closed: AbortSignal,
  budget = budgetLimit("save.createRetryTime"),
) {
  const deadline = Date.now() + budget;

  let retryAfterMs = 0;
  let unconfirmed = false;
  let busy = false;

  for (const backoff of DELAYS) {
    const delay = Math.max(backoff, retryAfterMs);

    if (closed.aborted || Date.now() + delay > deadline) {
      break;
    }

    if (delay) {
      await waitForRetry(delay, closed);
    }

    if (
      closed.aborted ||
      Date.now() > deadline ||
      (delay > 0 && submission.isOpen?.() === false)
    ) {
      break;
    }

    const answer = await sendWithin(
      command.request,
      closed,
      budgetLimit("save.createRequestTime"),
      (copy) => attempt(copy, submission),
    );

    if (answer && !("retryAfterMs" in answer)) {
      return { ...answer, unconfirmed };
    }

    if (!answer || answer.unknown) {
      unconfirmed = true;
    }

    busy = Boolean(answer);
    retryAfterMs = answer?.retryAfterMs ?? 0;
  }

  return { response: null, doc: null, unconfirmed, busy };
}
