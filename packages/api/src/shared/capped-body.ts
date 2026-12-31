import { ApiHttpError } from "./api-http-error";

interface BodyCap {
  maxBytes: number;
  tooLarge: string;
  unreadable: string;
}

function assertDeclaredLengthWithinCap(request: Request, cap: BodyCap) {
  const declared = request.headers.get("content-length")?.trim();

  if (declared && /^\d+$/.test(declared) && Number(declared) > cap.maxBytes) {
    throw new ApiHttpError(413, cap.tooLarge);
  }
}

export async function readCappedBody(
  request: Request,
  cap: BodyCap,
): Promise<Uint8Array<ArrayBuffer>> {
  assertDeclaredLengthWithinCap(request, cap);

  if (!request.body) {
    return new Uint8Array(0);
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      total += value.byteLength;

      if (total > cap.maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ApiHttpError(413, cap.tooLarge);
      }

      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ApiHttpError) {
      throw error;
    }

    throw new ApiHttpError(400, cap.unreadable);
  } finally {
    reader.releaseLock();
  }

  const joined = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return joined;
}
