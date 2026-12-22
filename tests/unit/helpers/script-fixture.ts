import { mkdir, mkdtemp } from "node:fs/promises";
import path from "node:path";

export async function createScriptFixture(name: string) {
  const cache = path.join(process.cwd(), ".tmp", ".cache");
  await mkdir(cache, { recursive: true });

  return await mkdtemp(path.join(cache, `${name}-`));
}
