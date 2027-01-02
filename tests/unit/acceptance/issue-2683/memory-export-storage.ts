import { StoredFileChangedError } from "../../../../packages/api/src/storage/private-file-store";
import type { ByteRange } from "../../../../packages/api/src/storage/private-file-store";
import type { TenantExportStorage } from "../../../../packages/api/src/storage/tenant-export-store";

interface StoredObject {
  bucket: string;
  key: string;
  bytes: Buffer;
}

export async function collectBytes(body: AsyncIterable<Uint8Array>) {
  const chunks: Uint8Array[] = [];

  for await (const chunk of body) {
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

export class MemoryExportStorage implements TenantExportStorage {
  readonly objects = new Map<string, Buffer>();
  readonly writes: string[] = [];
  readonly reads: string[] = [];
  readonly ranges: { name: string; from: number; to: number }[] = [];
  beforeWrite: ((key: string) => Promise<void>) | null = null;
  objectLimit: number;

  constructor(objectLimit = Number.POSITIVE_INFINITY) {
    this.objectLimit = objectLimit;
  }

  put({ bucket, key, bytes }: StoredObject) {
    this.objects.set(`${bucket}/${key}`, bytes);
  }

  async read(
    bucket: string,
    key: string,
    _tenantId?: string,
    range?: ByteRange,
  ): Promise<ReadableStream<Uint8Array> | null> {
    const name = `${bucket}/${key}`;
    this.reads.push(name);
    const bytes = this.objects.get(name);

    if (!bytes) {
      return null;
    }

    if (range && range.size !== bytes.byteLength) {
      throw new StoredFileChangedError("A stored file has another size.");
    }

    const { from, to } = range ?? { from: 0, to: bytes.byteLength };
    const sent = bytes.subarray(from, to);
    this.ranges.push({ name, from, to: from + sent.byteLength });

    return new Blob([new Uint8Array(sent)]).stream();
  }

  async readArchivePart(key: string) {
    return await this.read("tenant-exports", key);
  }

  async write(key: string, body: Uint8Array) {
    await this.beforeWrite?.(key);
    const name = `tenant-exports/${key}`;
    const bytes = Buffer.from(body);

    if (bytes.byteLength > this.objectLimit) {
      throw new Error("The object exceeded the maximum allowed size");
    }

    if (this.objects.has(name)) {
      return "exists" as const;
    }

    this.objects.set(name, bytes);
    this.writes.push(name);

    return "stored" as const;
  }
}
