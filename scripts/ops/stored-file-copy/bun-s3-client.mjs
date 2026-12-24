export async function openS3Client(options) {
  if (!process.versions.bun) {
    throw new Error("Run this script with Bun: it uses Bun's S3 client.");
  }

  const { S3Client } = await import("bun");

  return new S3Client(options);
}
