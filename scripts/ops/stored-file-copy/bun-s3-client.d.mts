import type { S3ClientLike } from "./store.mts";

export function openS3Client(options: {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}): Promise<S3ClientLike>;
