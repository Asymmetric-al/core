import { createHash } from "node:crypto";

export const digestOf = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

export function matchesReceipt(
  attachments: readonly { content: Buffer }[],
  issuedHash: string | null,
): boolean {
  const [file] = attachments;

  return (
    attachments.length === 1 &&
    file !== undefined &&
    digestOf(file.content) === issuedHash
  );
}
