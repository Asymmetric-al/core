const MAX_BYTES = 8 * 1024;

export interface Fields {
  value: (name: string) => string | null;
  repeated: boolean;
}

export function readFields(text: string): Fields | null {
  if (Buffer.byteLength(text) > MAX_BYTES) {
    return null;
  }

  const all = new URLSearchParams(text);
  const names = [...all.keys()];

  return {
    value(name) {
      const [value, ...others] = new Set(all.getAll(name));

      return others.length === 0 ? value || null : null;
    },
    repeated: new Set(names).size !== names.length,
  };
}

async function readAtMost(
  body: ReadableStream<Uint8Array>,
): Promise<string | null> {
  const parts = body.values();
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    for await (const chunk of parts) {
      size += chunk.byteLength;

      if (size > MAX_BYTES) {
        return null;
      }

      chunks.push(chunk);
    }
  } catch {
    return null;
  }

  return Buffer.concat(chunks).toString("utf-8");
}

export async function readForm(request: Request): Promise<Fields | null> {
  const type = request.headers.get("content-type")?.split(";", 1)[0];

  if (
    type?.trim().toLowerCase() !== "application/x-www-form-urlencoded" ||
    request.headers.has("content-encoding")
  ) {
    return null;
  }

  const text = request.body ? await readAtMost(request.body) : "";

  return text === null ? null : readFields(text);
}
