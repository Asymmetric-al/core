import { z } from "zod";

import type { Ports } from "./ports";
import { tryLater, unexpectedAnswer } from "./problem";

const ANSWER_WITHIN_MS = 20_000;

const FIRST_SERVER_ERROR = 500;

const MOST_BYTES = 32 * 1024 * 1024;

export async function ask(
  { fetch }: Ports,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
    });
  } catch {
    throw tryLater(new URL(url).host);
  }
}

export function secondsToWait({ headers }: Response, usual = 5): number {
  const seconds = Number(headers.get("retry-after") ?? Number.NaN);

  return Number.isInteger(seconds) && seconds > 0 ? seconds : usual;
}

export const isPaused = ({ status }: Response) =>
  status === 429 || status >= FIRST_SERVER_ERROR;

async function textOf({ body }: Response, address: string): Promise<string> {
  const chunks: Uint8Array[] = [];
  const stream: AsyncIterable<Uint8Array> | null = body;
  let size = 0;

  try {
    for await (const chunk of stream ?? []) {
      size += chunk.byteLength;

      if (size > MOST_BYTES) {
        break;
      }

      chunks.push(chunk);
    }
  } catch {
    throw tryLater(address);
  }

  if (size > MOST_BYTES) {
    throw unexpectedAnswer(address);
  }

  return Buffer.concat(chunks).toString("utf-8");
}

function jsonOf(text: string): z.infer<ReturnType<typeof z.json>> | undefined {
  try {
    return z.json().parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}

export async function read<Answer>(
  response: Response,
  schema: z.ZodType<Answer>,
  address: string,
): Promise<Answer> {
  const parsed = schema.safeParse(jsonOf(await textOf(response, address)));

  if (!parsed.success) {
    throw unexpectedAnswer(address);
  }

  return parsed.data;
}
