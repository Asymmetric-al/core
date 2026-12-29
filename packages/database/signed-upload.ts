import { scopeRetirementSignal } from "./document-scope";

const SIGNED_UPLOADS = "/storage/v1/object/upload/sign/";
const OBJECT = /^(?:[\w-]+\/)*[\w-]+$/;

export class UnusableUploadAddressError extends Error {
  override name = "UnusableUploadAddressError";
}

function isSignedFor(address: string, bucket: string): boolean {
  const store = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";

  if (!URL.canParse(address) || !URL.canParse(store)) {
    return false;
  }

  const url = new URL(address);
  const place = `${SIGNED_UPLOADS}${bucket}/`;

  return (
    url.origin === new URL(store).origin &&
    url.username === "" &&
    url.password === "" &&
    url.hash === "" &&
    url.pathname.startsWith(place) &&
    OBJECT.test(url.pathname.slice(place.length)) &&
    (url.searchParams.get("token") ?? "") !== ""
  );
}

export async function putToSignedAddress(
  address: string,
  {
    bucket,
    contentType,
    body,
    signal,
  }: {
    readonly bucket: string;
    readonly contentType: string;
    readonly body: ArrayBuffer;
    readonly signal: AbortSignal;
  },
): Promise<boolean> {
  if (!isSignedFor(address, bucket)) {
    throw new UnusableUploadAddressError();
  }

  const either = AbortSignal.any([signal, scopeRetirementSignal]);

  if (either.aborted) {
    return false;
  }

  try {
    const { ok } = await fetch(address, {
      method: "PUT",
      headers: { "content-type": contentType },
      body,
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: either,
    });

    return ok;
  } catch {
    return false;
  }
}
