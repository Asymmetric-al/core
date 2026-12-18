import { afterEach, describe, expect, it, vi } from "vitest";

import { baseUiCompliancePort } from "../fixtures/base-ui-compliance/playwright.config";

async function loadConfig() {
  vi.resetModules();

  return (await import("../fixtures/base-ui-compliance/playwright.config"))
    .default;
}

function webServerOf(config: Awaited<ReturnType<typeof loadConfig>>) {
  const server = config.webServer;

  if (!server || Array.isArray(server)) {
    throw new TypeError("Expected one web server");
  }

  return server;
}

describe("Base UI compliance fixture port", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("serves on 5198 unless BASE_UI_COMPLIANCE_PORT says otherwise", async () => {
    vi.stubEnv("BASE_UI_COMPLIANCE_PORT", "");
    const config = await loadConfig();

    expect(config.use?.baseURL).toBe("http://127.0.0.1:5198");
    expect(webServerOf(config).url).toBe("http://127.0.0.1:5198");
    expect(webServerOf(config).command).toBe(
      "node tests/fixtures/base-ui-compliance/server.mjs 5198",
    );
  });

  it("moves the fixture server and the tests together", async () => {
    vi.stubEnv("BASE_UI_COMPLIANCE_PORT", "5298");
    const config = await loadConfig();

    expect(config.use?.baseURL).toBe("http://127.0.0.1:5298");
    expect(webServerOf(config).url).toBe("http://127.0.0.1:5298");
    expect(webServerOf(config).command).toBe(
      "node tests/fixtures/base-ui-compliance/server.mjs 5298",
    );
    expect(webServerOf(config).reuseExistingServer).toBe(false);
  });

  it.each(["0", "x", "70000"])("refuses %s", (value) => {
    expect(() =>
      baseUiCompliancePort({ BASE_UI_COMPLIANCE_PORT: value }),
    ).toThrow(/BASE_UI_COMPLIANCE_PORT must be a TCP port/);
  });
});
