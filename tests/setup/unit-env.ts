import { afterAll, afterEach, beforeEach, expect } from "vitest";

import { repositoryGitEnvironment } from "../../scripts/git/environment.mjs";
import { installUnitNetwork } from "./unit-network.mjs";

const testPath = expect.getState().testPath?.replaceAll("\\", "/") ?? "";

if (
  !testPath.includes("/tests/unit/acceptance/") &&
  !(
    testPath.includes("/tests/integration/api-contract/") &&
    testPath.endsWith(".live.test.ts")
  ) &&
  !testPath.endsWith(".realstack.test.ts") &&
  !testPath.endsWith(".oracle.ts")
) {
  const network = installUnitNetwork();
  afterEach(() => network.reset());
  afterAll(() => network.close());
}

/**
 * Git hooks export checkout-local variables (`git rev-parse --local-env-vars`,
 * e.g. GIT_DIR from a linked worktree). Clear them for every test so temp-repo
 * helpers cannot write into the launching checkout (#2526).
 */
const repositoryEnvironment = repositoryGitEnvironment(process.env);

for (const name of Object.keys(process.env)) {
  if (
    !Object.hasOwn(repositoryEnvironment, name) &&
    !Reflect.deleteProperty(process.env, name)
  ) {
    throw new TypeError(
      `Could not clear ${name} from the unit test environment`,
    );
  }
}

process.env.SKIP_ENV_VALIDATION ??= "1";

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://example.supabase.co";

process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "example-anon-key";

process.env.PAYLOAD_SECRET = "unit-test-payload-secret";

/** Prevent CMS/auth unit tests from opening real Supabase when .env.local sets a service role key. */
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

delete process.env.STRIPE_SECRET_KEY;

delete process.env.NODE_COMPILE_CACHE;

const localStorageDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "localStorage",
);

const storage = new Map<string, string>();

if (!localStorageDescriptor || "get" in localStorageDescriptor) {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    enumerable: true,
    value: {
      get length() {
        return storage.size;
      },
      clear() {
        storage.clear();
      },
      getItem(key: string) {
        return storage.get(key) ?? null;
      },
      key(index: number) {
        return [...storage.keys()][index] ?? null;
      },
      removeItem(key: string) {
        storage.delete(key);
      },
      setItem(key: string, value: unknown) {
        storage.set(key, String(value));
      },
    },
  });
}

beforeEach(() => {
  if (
    typeof Element !== "undefined" &&
    (Element.prototype.getAnimations === undefined ||
      Element.prototype.getAnimations === null)
  ) {
    Element.prototype.getAnimations = function getAnimations() {
      return [];
    };
  }
});

const hasDocument = typeof window !== "undefined";

afterEach(async () => {
  try {
    if (hasDocument) {
      const { cleanup } = await import("@testing-library/react");
      cleanup();
    }
  } finally {
    storage.clear();
  }
});
