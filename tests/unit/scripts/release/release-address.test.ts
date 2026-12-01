import { describe, expect, it } from "vitest";

import {
  assertReleaseAddresses,
  parseReleaseAddress,
  releaseAddressProblem,
} from "../../../../scripts/release/release-address.mjs";

type Reply = { status?: number | null; stdout?: string; error?: Error };

function runner({
  push = ["https://github.com/Asymmetric-al/core.git"],
  fetch = push,
  ssh = { status: 0, stdout: "hostname github.com\nport 22\n" } as Reply,
  sshCommand = "",
}: {
  push?: string[];
  fetch?: string[];
  ssh?: Reply;
  sshCommand?: string;
} = {}) {
  const calls: string[][] = [];
  const run = (command: string, args: string[]) => {
    calls.push([command, ...args]);
    if (command === "ssh") return { status: 0, stdout: "", ...ssh };
    if (args[0] === "config") {
      return { status: sshCommand ? 0 : 1, stdout: sshCommand };
    }
    const addresses = args.includes("--push") ? push : fetch;
    return { status: 0, stdout: `${addresses.join("\n")}\n` };
  };
  return { run, calls };
}

const check = (options: Parameters<typeof runner>[0], env = {}) => {
  const { run, calls } = runner(options);
  let message = "";
  try {
    assertReleaseAddresses("origin", { run, env });
  } catch (error) {
    message = (error as Error).message;
  }
  return { message, calls };
};

describe("where a release reads from and pushes to (AL-2671, fix round 2, R6)", () => {
  it.each([
    "https://github.com/Asymmetric-al/core.git",
    "https://github.com/Asymmetric-al/core",
    "https://github.com:443/Asymmetric-al/core.git",
    "https://GitHub.com/asymmetric-al/Core.git/",
    "https://someone:credential@github.com/Asymmetric-al/core.git",
  ])("takes the HTTPS address %s without asking anything", (address) => {
    expect(parseReleaseAddress(address)).toEqual({ transport: "https" });
    const { message, calls } = check({ push: [address] });
    expect(message).toBe("");
    expect(calls.map((call) => call[0])).toEqual(["git", "git"]);
  });

  it.each([
    "https://github.example.com/Asymmetric-al/core.git",
    "https://github.com.example.com/Asymmetric-al/core.git",
    "https://github.com@example.com/Asymmetric-al/core.git",
    "https://github.com:8443/Asymmetric-al/core.git",
    "https://github.com/Asymmetric-al/core-fork.git",
    "https://github.com/someone/core.git",
    "https://github.com/Asymmetric-al/core.git?x=1",
    "http://github.com/Asymmetric-al/core.git",
    "git://github.com/Asymmetric-al/core.git",
    "/srv/git/Asymmetric-al/core.git",
    "",
  ])("refuses %s as not Asymmetric-al/core on github.com", (address) => {
    expect(parseReleaseAddress(address)).toBeNull();
    expect(check({ push: [address] }).message).toMatch(
      /the push address of remote "origin" is refused/,
    );
  });

  it("checks the address after Git's own rewriting: it asks Git, with --push for the push, and takes what Git answers", () => {
    const { message, calls } = check({});
    expect(message).toBe("");
    expect(calls).toEqual([
      ["git", "remote", "get-url", "--push", "--all", "origin"],
      ["git", "remote", "get-url", "--all", "origin"],
    ]);
  });

  it("checks the fetch address the same way", () => {
    const { message } = check({
      fetch: ["https://github.example.com/Asymmetric-al/core.git"],
    });
    expect(message).toMatch(/the fetch address of remote "origin" is refused/);
  });

  it("refuses a remote with two push addresses, and one Git cannot name", () => {
    expect(
      check({
        push: [
          "https://github.com/Asymmetric-al/core.git",
          "https://github.example.com/Asymmetric-al/core.git",
        ],
      }).message,
    ).toMatch(/it has 2 push addresses, not one/);
    expect(check({ push: [] }).message).toMatch(/it has 0 push addresses/);
  });

  it("never prints the address, and names the HTTPS address to use", () => {
    const { message } = check({
      push: ["https://user:credential@github.example.com/Asymmetric-al/core"],
    });
    expect(message).not.toContain("credential");
    expect(message).not.toContain("github.example.com");
    expect(message).toMatch(
      /Use https:\/\/github\.com\/Asymmetric-al\/core\.git for it\.$/,
    );
  });

  it.each([
    ["git@github.com:Asymmetric-al/core.git", ["-G", "git@github.com"]],
    ["ssh://git@github.com/Asymmetric-al/core", ["-G", "git@github.com"]],
    [
      "ssh://git@work:2222/Asymmetric-al/core.git",
      ["-G", "-p", "2222", "git@work"],
    ],
    ["work:Asymmetric-al/core.git", ["-G", "work"]],
  ])(
    "takes the SSH address %s only on the SSH client's own word that it connects to github.com",
    (address, asked) => {
      const { message, calls } = check({ push: [address], fetch: [address] });
      expect(message).toBe("");
      expect(calls.filter((call) => call[0] === "ssh")).toEqual([
        ["ssh", ...asked],
        ["ssh", ...asked],
      ]);
    },
  );

  it.each<[string, Parameters<typeof runner>[0], Record<string, string>]>([
    [
      "the client would connect to another host",
      { ssh: { stdout: "hostname github.enterprise.example\n" } },
      {},
    ],
    [
      "the client goes through a proxy command",
      { ssh: { stdout: "hostname github.com\nproxycommand nc relay 22\n" } },
      {},
    ],
    [
      "the client goes through a jump host",
      { ssh: { stdout: "hostname github.com\nproxyjump relay\n" } },
      {},
    ],
    ["the client cannot be asked", { ssh: { status: 255 } }, {}],
    [
      "there is no client",
      { ssh: { status: null, error: new Error("spawnSync ssh ENOENT") } },
      {},
    ],
    ["the client names no host", { ssh: { stdout: "port 22\n" } }, {}],
    [
      "Git is told to use another program by GIT_SSH_COMMAND",
      {},
      { GIT_SSH_COMMAND: "ssh -F other" },
    ],
    [
      "Git is told to use another program by GIT_SSH",
      {},
      { GIT_SSH: "/opt/plink" },
    ],
    [
      "Git is told to use another program by core.sshCommand",
      { sshCommand: "ssh -F other" },
      {},
    ],
  ])("refuses an SSH address when %s", (_label, options, env) => {
    const address = "git@github.com:Asymmetric-al/core.git";
    const { message } = check(
      { push: [address], fetch: [address], ...options },
      env,
    );
    expect(message).toMatch(/the push address of remote "origin" is refused/);
    expect(message).toMatch(
      /Use https:\/\/github\.com\/Asymmetric-al\/core\.git/,
    );
  });

  it("refuses an SSH address of another repository without asking the client", () => {
    const { run, calls } = runner();
    expect(
      releaseAddressProblem("git@github.com:someone/core.git", {
        run,
        env: {},
      }),
    ).toMatch(/not Asymmetric-al\/core on github\.com/);
    expect(calls).toEqual([]);
  });
});
