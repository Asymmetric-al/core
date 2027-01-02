import { z } from "zod";

import { WEB_STUDIO_SAVE_KEY_HEADER } from "../../../cms/save-key";
import { WEB_STUDIO_LOADED_AT_HEADER } from "../../../cms/stale-document";

export function nameSave(request: Request, loadedAt?: string | null) {
  request.headers.set(WEB_STUDIO_SAVE_KEY_HEADER, crypto.randomUUID());

  if (loadedAt) {
    request.headers.set(WEB_STUDIO_LOADED_AT_HEADER, loadedAt);
  }

  return request;
}

export async function content(request: Request) {
  const copy = request.clone();

  if (copy.headers.get("content-type")?.startsWith("multipart/form-data")) {
    const form = await copy.formData();

    return z.string().catch("").parse(form.get("_payload"));
  }

  return await copy.text();
}

export async function runWithin<T>(
  caller: AbortSignal | undefined,
  timeout: number | null,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T | null> {
  const limit = new AbortController();

  const signal = caller
    ? AbortSignal.any([caller, limit.signal])
    : limit.signal;

  const timer =
    timeout === null ? undefined : setTimeout(() => limit.abort(), timeout);

  let stop = (): void => undefined;

  const stopped = new Promise<null>((resolve) => {
    stop = () => resolve(null);
    signal.addEventListener("abort", stop, { once: true });
  });

  try {
    signal.throwIfAborted();

    return await Promise.race([run(signal), stopped]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

export function sendWithin<T>(
  request: Request,
  caller: AbortSignal,
  timeout: number | null,
  send: (copy: Request) => Promise<T>,
): Promise<T | null> {
  return runWithin(caller, timeout, (signal) =>
    send(new Request(request.clone(), { signal })),
  );
}
