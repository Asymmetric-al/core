import { readJsonBody } from "@asym/lib/http/fetch-result";
import { deepMergeSimple, PREFERENCE_KEYS } from "payload/shared";

import { isJsonBodyRecord } from "../../../../lib/value-guards";

import type { JsonBodyValue } from "../../../../lib/value-guards";

type Send = (init?: RequestInit) => Promise<Response>;

const PREFERENCE = /^\/web-studio\/api\/payload-preferences\/([^/]+)\/?$/;

export function storedPreferenceKey(pathname: string): string | null {
  const key = PREFERENCE.exec(pathname)?.[1] ?? null;

  return key === PREFERENCE_KEYS.PINNED_DOCUMENTS ? null : key;
}

async function valueOf(source: Response): Promise<JsonBodyValue> {
  const { body, ok } = await readJsonBody(source);

  return ok && isJsonBodyRecord(body) ? body.value : undefined;
}

const addTo = (stored: JsonBodyValue, chosen: JsonBodyValue): JsonBodyValue =>
  isJsonBodyRecord(stored) && isJsonBodyRecord(chosen)
    ? deepMergeSimple(stored, chosen)
    : chosen;

export function createPreferenceSender() {
  const unread = new Map<string, Promise<unknown>>();

  const read = async (key: string, answer: Promise<Response>) => {
    const response = await answer.catch(() => null);

    if (response && (await valueOf(response.clone())) !== undefined) {
      unread.delete(key);

      return response;
    }

    unread.set(key, unread.get(key) ?? Promise.resolve());

    return Response.json({ errors: [] });
  };

  const add = async (send: Send, init?: RequestInit) => {
    const answer = await send({ ...init, body: undefined, method: "GET" });
    const stored = await valueOf(answer.clone());

    if (stored === undefined) {
      if (answer.ok) {
        throw new TypeError("The stored choices could not be read.");
      }

      return answer;
    }

    const value = addTo(stored, await valueOf(new Response(init?.body)));

    return await send({ ...init, body: JSON.stringify({ value }) });
  };

  return async (
    key: string,
    method: string,
    send: Send,
    init?: RequestInit,
  ): Promise<Response> => {
    if (method === "GET") {
      return await read(key, send());
    }

    const earlier = unread.get(key);

    if (method !== "POST" || !earlier) {
      return await send();
    }

    const added = earlier.then(() => add(send, init));

    unread.set(
      key,
      added.catch(() => undefined),
    );

    return await added;
  };
}
