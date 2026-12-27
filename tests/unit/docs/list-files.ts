import { readdirSync } from "node:fs";
import path from "node:path";

export function listFiles(root: string, relativeRoot = ""): string[] {
  const directory = path.join(root, relativeRoot);

  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const relativePath = path.join(relativeRoot, entry.name);

    return entry.isDirectory()
      ? listFiles(root, relativePath)
      : [relativePath.replaceAll("\\", "/")];
  });
}
