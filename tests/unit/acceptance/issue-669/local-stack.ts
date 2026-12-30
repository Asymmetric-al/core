import type { Client } from "pg";

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function requireLocalStack(url: string | undefined, db: Client) {
  const hosts = [url ? new URL(url).hostname : "", db.host];

  if (!hosts.every((host) => LOCAL.has(host))) {
    throw new Error("A disposable local Supabase stack is required");
  }
}
