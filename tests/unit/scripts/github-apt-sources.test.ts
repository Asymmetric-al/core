import { describe, expect, it, test } from "vitest";

import {
  aptFixture,
  describeLinux,
  installCases,
  runnerImageAptFiles,
  ubuntuSources,
  updateCalls,
} from "./support/github-apt-fixture";

describeLinux("github apt prepares existing Ubuntu sources over HTTPS", () => {
  describe.each(["sources.list", "sources.list.d/ubuntu.list"])(
    "legacy %s",
    (file) => {
      it.each(ubuntuSources)(
        "normalizes %s without changing options, suites or components",
        (_name, inputUri, expectedUri) => {
          const fixture = aptFixture({
            [file]: `deb [arch=amd64,arm64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] ${inputUri} noble-updates main restricted universe multiverse\ndeb-src ${inputUri} noble-security main universe\n`,
          });

          const result = fixture.run();

          expect({
            status: result.status,
            sources: fixture.read(file),
          }).toEqual({
            status: 0,
            sources: `deb [arch=amd64,arm64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] ${expectedUri} noble-updates main restricted universe multiverse\ndeb-src ${expectedUri} noble-security main universe\n`,
          });
        },
      );
    },
  );

  test.each(ubuntuSources)(
    "normalizes Deb822 %s while preserving Signed-By and security pockets",
    (_name, inputUri, expectedUri) => {
      const file = "sources.list.d/ubuntu.sources";

      const fixture = aptFixture({
        [file]: `Types: deb deb-src\nURIs: ${inputUri}\nSuites: noble noble-updates noble-backports noble-security\nComponents: main restricted universe multiverse\nArchitectures: amd64 arm64\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n`,
      });

      const result = fixture.run();

      expect({ status: result.status, sources: fixture.read(file) }).toEqual({
        status: 0,
        sources: `Types: deb deb-src\nURIs: ${expectedUri}\nSuites: noble noble-updates noble-backports noble-security\nComponents: main restricted universe multiverse\nArchitectures: amd64 arm64\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n`,
      });
    },
  );

  test("normalizes official mirror-file entries while preserving unrelated entries", () => {
    const fixture = aptFixture({
      "apt-mirrors.txt":
        "http://azure.archive.ubuntu.com/ubuntu/\nhttps://azure.archive.ubuntu.com/ubuntu/\nhttp://archive.ubuntu.com/ubuntu/\nhttp://security.ubuntu.com/ubuntu/\nhttps://archive.ubuntu.com/ubuntu/\nhttp://mirror.example.org/ubuntu/\n",
    });

    const result = fixture.run();

    expect({
      status: result.status,
      mirrors: fixture.read("apt-mirrors.txt"),
    }).toEqual({
      status: 0,
      mirrors:
        "https://archive.ubuntu.com/ubuntu/\nhttps://archive.ubuntu.com/ubuntu/\nhttps://archive.ubuntu.com/ubuntu/\nhttps://security.ubuntu.com/ubuntu/\nhttps://archive.ubuntu.com/ubuntu/\nhttp://mirror.example.org/ubuntu/\n",
    });
  });

  test("preserves unrelated hosts, repository paths, comments and lookalike endpoints", () => {
    const sources =
      "deb http://mirror.example.org/ubuntu noble main\ndeb http://archive.ubuntu.com.example.org/ubuntu noble main\ndeb http://azure.archive.ubuntu.com.example.org/ubuntu noble main\ndeb http://security.ubuntu.com.example.org/ubuntu noble-security main\ndeb http://archive.ubuntu.com/ubuntu-other noble main\ndeb http://azure.archive.ubuntu.com/ubuntu-other noble main\ndeb http://security.ubuntu.com/ubuntu-other noble-security main\ndeb http://archive.ubuntu.com:8080/ubuntu noble main\ndeb mirror+file:/etc/apt/apt-mirrors.txt.other noble main\n# third-party note: http://archive.ubuntu.com/ubuntu\n";

    const fixture = aptFixture({ "sources.list.d/unrelated.list": sources });
    const result = fixture.run();

    expect({
      status: result.status,
      sources: fixture.read("sources.list.d/unrelated.list"),
    }).toEqual({ status: 0, sources });
  });

  test("preserves mixed Deb822 URI fields, continuation lines and embedded signing keys", () => {
    const file = "sources.list.d/mixed.sources";

    const fixture = aptFixture({
      [file]:
        "Types: deb\nURIs: http://archive.ubuntu.com/ubuntu/ http://mirror.example.org/ubuntu/\n http://security.ubuntu.com/ubuntu/\nSuites: noble noble-security\nComponents: main universe\nArchitectures: amd64\nSigned-By:\n -----BEGIN PGP PUBLIC KEY BLOCK-----\n .\n fixture-key-material\n -----END PGP PUBLIC KEY BLOCK-----\n\nTypes: deb\nURIs: http://vendor.example.org/packages\nSuites: stable\nComponents: main\nSigned-By: /usr/share/keyrings/vendor.gpg\n",
    });

    const result = fixture.run();

    expect({ status: result.status, sources: fixture.read(file) }).toEqual({
      status: 0,
      sources:
        "Types: deb\nURIs: https://archive.ubuntu.com/ubuntu/ http://mirror.example.org/ubuntu/\n https://security.ubuntu.com/ubuntu/\nSuites: noble noble-security\nComponents: main universe\nArchitectures: amd64\nSigned-By:\n -----BEGIN PGP PUBLIC KEY BLOCK-----\n .\n fixture-key-material\n -----END PGP PUBLIC KEY BLOCK-----\n\nTypes: deb\nURIs: http://vendor.example.org/packages\nSuites: stable\nComponents: main\nSigned-By: /usr/share/keyrings/vendor.gpg\n",
    });
  });

  test("leaves already-normalized source and mirror files unchanged on repeated preparation", () => {
    const files = {
      "sources.list":
        "deb https://archive.ubuntu.com/ubuntu noble-updates main\n",
      "sources.list.d/ubuntu.sources":
        "Types: deb\nURIs: https://security.ubuntu.com/ubuntu/\nSuites: noble-security\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
      "apt-mirrors.txt":
        "https://archive.ubuntu.com/ubuntu/\nhttps://security.ubuntu.com/ubuntu/\n",
    };

    const fixture = aptFixture(files);
    const first = fixture.run();
    const second = fixture.run();

    expect({
      statuses: [first.status, second.status],
      files: Object.fromEntries(
        Object.keys(files).map((file) => [file, fixture.read(file)]),
      ),
    }).toEqual({ statuses: [0, 0], files });
  });

  test("remains idempotent after normalizing HTTP and Azure source forms", () => {
    const fixture = aptFixture({
      "sources.list": "deb http://azure.archive.ubuntu.com/ubuntu noble main\n",
      "sources.list.d/security.sources":
        "Types: deb\nURIs: http://security.ubuntu.com/ubuntu/\nSuites: noble-security\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
    });

    const first = fixture.run();
    const second = fixture.run();

    expect({
      statuses: [first.status, second.status],
      archive: fixture.read("sources.list"),
      security: fixture.read("sources.list.d/security.sources"),
    }).toEqual({
      statuses: [0, 0],
      archive: "deb https://archive.ubuntu.com/ubuntu noble main\n",
      security:
        "Types: deb\nURIs: https://security.ubuntu.com/ubuntu/\nSuites: noble-security\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
    });
  });

  test("retains the existing Microsoft .list disabling behavior", () => {
    const fixture = aptFixture({
      "sources.list.d/microsoft.list":
        "deb [arch=amd64 signed-by=/usr/share/keyrings/microsoft.gpg] https://packages.microsoft.com/repos/code stable main\n",
    });

    fixture.run();

    expect(fixture.read("sources.list.d/microsoft.list")).toBe(
      "# disabled by core CI apt prep: deb [arch=amd64 signed-by=/usr/share/keyrings/microsoft.gpg] https://packages.microsoft.com/repos/code stable main\n",
    );
  });

  test("retains the existing Microsoft Deb822 disabling behavior", () => {
    const sources =
      "Types: deb\nURIs: https://packages.microsoft.com/repos/code\nSuites: stable\nComponents: main\nSigned-By: /usr/share/keyrings/microsoft.gpg\n";

    const fixture = aptFixture({ "sources.list.d/microsoft.sources": sources });
    fixture.run();

    expect({
      originalExists: fixture.exists("sources.list.d/microsoft.sources"),
      disabledSources: fixture.read(
        "sources.list.d/microsoft.sources.disabled-by-core-ci",
      ),
    }).toEqual({ originalExists: false, disabledSources: sources });
  });

  test("sets only the established Acquire timeout and retry settings", () => {
    const fixture = aptFixture();
    fixture.run();

    expect(fixture.read("apt.conf.d/99-core-ci-timeouts")).toBe(
      'Acquire::http::Timeout "20";\nAcquire::https::Timeout "20";\nAcquire::Retries "2";\n',
    );
  });
});

describeLinux(
  "github apt fallback discovery, Ubuntu host scoping, and reversal (AL-2671)",
  () => {
    test.each(installCases)(
      "%s falls back to the runner image mirror when official archive update fails or exits 0 with warnings",
      (script) => {
        const fixture = aptFixture(runnerImageAptFiles);

        const result = fixture.run({
          script,
          unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
          forceZeroWarningOnUnreachable: true,
        });

        expect({
          status: result.status,
          unableToLocate: result.stderr.includes("Unable to locate package"),
        }).toEqual({ status: 0, unableToLocate: false });
        expect(fixture.exists("apt.conf.d/99-core-ci-error-mode")).toBe(false);
        expect(result.updateUris).toHaveLength(2);
        expect(result.updateUris[0]).toContain(
          "https://archive.ubuntu.com/ubuntu",
        );
        expect(result.updateUris[1]).toBe(
          "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
        );
        expect(result.installUris).toEqual([
          "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
        ]);
        expect(fixture.read("sources.list.d/ubuntu.sources")).toContain(
          "Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg",
        );
      },
    );

    test.each(installCases)(
      "%s also installs through a direct Azure mirror in legacy sources.list when official archive is unreachable",
      (script) => {
        const fixture = aptFixture({
          "sources.list":
            "deb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] http://azure.archive.ubuntu.com/ubuntu resolute main universe\ndeb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] http://security.ubuntu.com/ubuntu resolute-security main universe\n",
        });

        const result = fixture.run({
          script,
          unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
        });

        expect({
          status: result.status,
          unableToLocate: result.stderr.includes("Unable to locate package"),
        }).toEqual({ status: 0, unableToLocate: false });
        expect(result.updateUris).toHaveLength(2);
        expect(result.updateUris[0]).toContain(
          "https://archive.ubuntu.com/ubuntu",
        );
        expect(result.updateUris[1]).toBe(
          "http://azure.archive.ubuntu.com/ubuntu http://azure.archive.ubuntu.com/ubuntu",
        );
        expect(result.installUris).toEqual([
          "http://azure.archive.ubuntu.com/ubuntu http://azure.archive.ubuntu.com/ubuntu",
        ]);
        expect(fixture.read("sources.list")).toContain(
          "[arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg]",
        );
      },
    );

    test("discovers a fallback mirror when Deb822 Types lists deb on a continuation line, and still excludes deb-src-only stanzas", () => {
      const multilineDeb = aptFixture({
        "apt-mirrors.txt": "http://azure.archive.ubuntu.com/ubuntu/\n",
        "sources.list.d/ubuntu.sources":
          "Types: deb-src\n deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: resolute\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
      });

      const debRes = multilineDeb.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect(debRes.status, debRes.stderr).toBe(0);
      expect(debRes.updateUris[1]).toBe(
        "http://azure.archive.ubuntu.com/ubuntu/",
      );

      const debSrcOnly = aptFixture({
        "apt-mirrors.txt": "http://azure.archive.ubuntu.com/ubuntu/\n",
        "sources.list.d/ubuntu.sources":
          "Types: deb-src\n # deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: resolute\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n\nTypes: deb\nURIs: https://archive.ubuntu.com/ubuntu\nSuites: resolute\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
      });

      const srcRes = debSrcOnly.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect(srcRes.status).toBe(100);
      expect(srcRes.stderr).toContain(
        "no runner image fallback mirror available",
      );
      expect(srcRes.contactedHosts).not.toContain("azure.archive.ubuntu.com");
    });

    test.each([
      [
        "ARM ports.ubuntu.com",
        "http://ports.ubuntu.com/ubuntu-ports",
        "ports.ubuntu.com",
      ],
      [
        "regional us.archive.ubuntu.com",
        "http://us.archive.ubuntu.com/ubuntu",
        "us.archive.ubuntu.com",
      ],
      [
        "Ubuntu-keyring signed regional mirror",
        "https://regional-mirror.example.net/ubuntu",
        "regional-mirror.example.net",
      ],
    ])(
      "treats %s configured in ubuntu.sources as an Ubuntu source and fails refresh instead of calling it unrelated",
      (_label, uri, host) => {
        const fixture = aptFixture({
          "sources.list.d/ubuntu.sources": `Types: deb\nURIs: ${uri}\nSuites: resolute\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n`,
        });

        const result = fixture.run({
          script: "install-postgresql-client.sh",
          unreachableHosts: [host],
        });

        expect({
          status: result.status,
          calledUnrelated: /unrelated source/i.test(result.stderr),
          installCalls: result.calls.filter((call) =>
            call.includes("apt-get install"),
          ),
        }).toEqual({
          status: 100,
          calledUnrelated: false,
          installCalls: [],
        });
      },
    );

    test.each(installCases)(
      "%s fails without attempting install and names both sources when official archive and runner image mirror are both unreachable",
      (script) => {
        const fixture = aptFixture(runnerImageAptFiles);

        const result = fixture.run({
          script,
          unreachableHosts: [
            "archive.ubuntu.com",
            "security.ubuntu.com",
            "azure.archive.ubuntu.com",
          ],
        });

        const output = `${result.stdout}\n${result.stderr}`;

        const scriptDiagnosticLines = output
          .split("\n")
          .filter((line) => line.startsWith("apt-get update (index refresh)"));

        expect({
          failed: result.status !== null && result.status !== 0,
          installCalls: result.calls.filter((call) =>
            call.includes("apt-get install"),
          ),
          mentionsOfficialHostOnly: scriptDiagnosticLines.some(
            (line) =>
              line.includes("(https://archive.ubuntu.com)") &&
              !line.includes("/ubuntu"),
          ),
          mentionsFallbackHostOnly: scriptDiagnosticLines.some(
            (line) =>
              line.includes("(http://azure.archive.ubuntu.com)") &&
              !line.includes("/ubuntu"),
          ),
          mentionsRefresh: /index refresh|apt-get update/i.test(result.stderr),
        }).toEqual({
          failed: true,
          installCalls: [],
          mentionsOfficialHostOnly: true,
          mentionsFallbackHostOnly: true,
          mentionsRefresh: true,
        });
      },
    );

    test("rejects a reachable credentialed mirror in apt-mirrors.txt without contacting it or printing credentials", () => {
      const fixture = aptFixture({
        "apt-mirrors.txt":
          "http://ci-user:top-secret-token@mirror.example.org/ubuntu/\n",
        "sources.list.d/ubuntu.sources":
          "Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: resolute\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
      });

      const result = fixture.run({
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      const output = `${result.stdout}\n${result.stderr}`;

      expect(result.status).toBe(100);
      expect(output).not.toContain("top-secret-token");
      expect(output).not.toContain("ci-user:");
      expect(result.stderr).toContain(
        "no runner image fallback mirror available",
      );
      expect(result.contactedHosts).not.toContain("mirror.example.org");
      expect(result.contactedHosts).toEqual([
        "archive.ubuntu.com",
        "archive.ubuntu.com",
      ]);
    });

    test.each(installCases)(
      "%s uses only the official HTTPS archive with no extra attempt or delay when healthy",
      (script, packages) => {
        const fixture = aptFixture(runnerImageAptFiles);

        const result = fixture.run({
          script,
          unreachableHosts: [],
        });

        expect({
          status: result.status,
          calls: result.calls,
          updateUris: result.updateUris,
          installUris: result.installUris,
        }).toEqual({
          status: 0,
          calls: [
            ...updateCalls,
            `timeout --kill-after=10s 240s apt-get install -y ${packages}`,
            `apt-get install -y ${packages}`,
          ],
          updateUris: [
            "https://archive.ubuntu.com/ubuntu https://security.ubuntu.com/ubuntu/",
          ],
          installUris: [
            "https://archive.ubuntu.com/ubuntu https://security.ubuntu.com/ubuntu/",
          ],
        });
      },
    );

    test.each(installCases)(
      "%s ignores an unrelated third-party feed failure with a warning when Ubuntu indexes arrive and leaves no strict config behind",
      (script, packages) => {
        const fixture = aptFixture({
          ...runnerImageAptFiles,
          "sources.list.d/third-party.list":
            "deb https://third-party.example.invalid/repo resolute main\n",
        });

        const result = fixture.run({
          script,
          unreachableHosts: ["third-party.example.invalid"],
        });

        expect({
          status: result.status,
          calls: result.calls,
          strictConfLeftBehind: fixture.exists(
            "apt.conf.d/99-core-ci-error-mode",
          ),
          warnsUnrelated:
            /warning/i.test(result.stderr) &&
            result.stderr.includes("https://third-party.example.invalid"),
          updateCount: result.updateUris.length,
        }).toEqual({
          status: 0,
          calls: [
            ...updateCalls,
            `timeout --kill-after=10s 240s apt-get install -y ${packages}`,
            `apt-get install -y ${packages}`,
          ],
          strictConfLeftBehind: false,
          warnsUnrelated: true,
          updateCount: 1,
        });
      },
    );

    test("runs apt-get update under LC_ALL=C so localized warnings cannot defeat failure detection", () => {
      const fixture = aptFixture(runnerImageAptFiles);

      const result = fixture.run({
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
        forceZeroWarningOnUnreachable: true,
        checkLocale: true,
        env: { LC_ALL: "fr_FR.UTF-8" },
      });

      expect(result.status).toBe(0);
      expect(result.updateUris).toHaveLength(2);
      expect(result.updateUris[1]).toBe(
        "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
      );
    });

    test.each(installCases)(
      "%s fails closed when apt-get update reports an unattributable error",
      (script) => {
        const fixture = aptFixture(runnerImageAptFiles);

        const result = fixture.run({
          script,
          unattributableUpdateError: true,
        });

        expect({
          status: result.status,
          installCalls: result.calls.filter((call) =>
            call.includes("apt-get install"),
          ),
        }).toEqual({ status: 100, installCalls: [] });
      },
    );

    test("reverses only its own fallback rewrite on a later step without reviving deleted or edited files", () => {
      const fixture = aptFixture({
        ...runnerImageAptFiles,
        "sources.list.d/extra-removed.list":
          "deb https://extra-a.example.org/apt resolute main\n",
        "sources.list.d/extra-edited.list":
          "deb https://extra-b.example.org/apt resolute main\n",
      });

      const first = fixture.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect(first.status).toBe(0);

      fixture.remove("sources.list.d/extra-removed.list");
      fixture.write(
        "sources.list.d/extra-edited.list",
        "deb https://extra-b.example.org/apt resolute main universe\n",
      );
      fixture.write(
        "sources.list.d/extra-added.list",
        "deb https://extra-c.example.org/apt resolute main\n",
      );
      fixture.write(
        "sources.list.d/ubuntu.sources",
        `# edited between steps\n${fixture.read("sources.list.d/ubuntu.sources")}`,
      );

      const second = fixture.run({
        script: "install-postgresql-client.sh",
        unreachableHosts: [],
      });

      expect({
        status: second.status,
        removedStillGone: !fixture.exists("sources.list.d/extra-removed.list"),
        editedPreserved: fixture.read("sources.list.d/extra-edited.list"),
        addedPreserved: fixture.exists("sources.list.d/extra-added.list"),
        ubuntuCommentPreserved: fixture
          .read("sources.list.d/ubuntu.sources")
          .startsWith("# edited between steps\n"),
        officialRestored: second.updateUris[0]?.split(" ").sort(),
      }).toEqual({
        status: 0,
        removedStillGone: true,
        editedPreserved:
          "deb https://extra-b.example.org/apt resolute main universe\n",
        addedPreserved: true,
        ubuntuCommentPreserved: true,
        officialRestored: [
          "https://archive.ubuntu.com/ubuntu",
          "https://extra-b.example.org/apt",
          "https://extra-c.example.org/apt",
          "https://security.ubuntu.com/ubuntu/",
        ],
      });
    });

    test("preserves a co-located direct entry for the chosen mirror in the same file while reversing only the helper-rewritten entry", () => {
      const mirror = "http://mirror.example.org/ubuntu/";

      const fixture = aptFixture({
        "apt-mirrors.txt": `${mirror}\n`,
        "sources.list.d/ubuntu.sources": `Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: resolute\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n`,
        "sources.list.d/mixed.list": `deb ${mirror} resolute-partner main\ndeb https://archive.ubuntu.com/ubuntu resolute universe\n`,
      });

      const first = fixture.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect(first.status).toBe(0);
      expect(fixture.read("sources.list.d/mixed.list")).toBe(
        `deb ${mirror} resolute-partner main\ndeb ${mirror} resolute universe\n`,
      );

      const second = fixture.run({
        script: "install-postgresql-client.sh",
        unreachableHosts: [],
      });

      expect(second.status).toBe(0);
      expect(fixture.read("sources.list.d/mixed.list")).toBe(
        `deb ${mirror} resolute-partner main\ndeb https://archive.ubuntu.com/ubuntu resolute universe\n`,
      );
    });

    test("does not rewrite direct mirror entries across unrelated files when the substitution record is missing even if the marker says fallback", () => {
      const mirror = "http://mirror.example.org/ubuntu/";
      const directFile = `deb ${mirror} resolute-partner main\n`;

      const fixture = aptFixture({
        "apt-mirrors.txt": `${mirror}\n`,
        "sources.list.d/ubuntu.sources":
          runnerImageAptFiles["sources.list.d/ubuntu.sources"],
        "sources.list.d/direct-partner.list": directFile,
      });

      fixture.write(".core-ci-apt-source", `fallback\t${mirror}\n`);

      const result = fixture.run({
        script: "prepare-apt.sh",
        unreachableHosts: [],
      });

      expect(result.status).toBe(0);
      expect(fixture.read("sources.list.d/direct-partner.list")).toBe(
        directFile,
      );
    });

    test("recovers a fallback rewrite interrupted between file write and active-source marker write on the next run", () => {
      const mirror = "http://mirror.example.org/ubuntu/";

      const fixture = aptFixture({
        "apt-mirrors.txt": `${mirror}\n`,
        "sources.list.d/ubuntu.sources":
          runnerImageAptFiles["sources.list.d/ubuntu.sources"],
      });

      const first = fixture.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect(first.status).toBe(0);

      fixture.write(
        ".core-ci-apt-source",
        "official\thttps://archive.ubuntu.com/ubuntu\n",
      );

      const second = fixture.run({
        script: "install-postgresql-client.sh",
        unreachableHosts: [],
      });

      expect(second.status).toBe(0);
      expect(second.updateUris).toEqual([
        "https://archive.ubuntu.com/ubuntu https://security.ubuntu.com/ubuntu/",
      ]);
    });

    test("reverses a non-Azure fallback mirror back to official HTTPS on a later call without copying saved files", () => {
      const fixture = aptFixture({
        "apt-mirrors.txt": "http://mirror.example.org/ubuntu/\n",
        "sources.list.d/ubuntu.sources":
          runnerImageAptFiles["sources.list.d/ubuntu.sources"],
      });

      const first = fixture.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect(first.status).toBe(0);
      expect(first.installUris).toEqual([
        "http://mirror.example.org/ubuntu/ http://mirror.example.org/ubuntu/",
      ]);

      fixture.write(
        "sources.list.d/ubuntu.sources",
        `# keep edit\n${fixture.read("sources.list.d/ubuntu.sources")}`,
      );

      const second = fixture.run({
        script: "install-postgresql-client.sh",
        unreachableHosts: [],
      });

      expect(second.status).toBe(0);
      expect(second.updateUris).toEqual([
        "https://archive.ubuntu.com/ubuntu https://security.ubuntu.com/ubuntu/",
      ]);
      expect(
        fixture
          .read("sources.list.d/ubuntu.sources")
          .startsWith("# keep edit\n"),
      ).toBe(true);
    });

    test("ignores an incomplete snapshot directory left by a failed copy and captures a fresh snapshot", () => {
      const fixture = aptFixture(runnerImageAptFiles);
      fixture.mkdir(".core-ci-image-sources/sources.list.d");

      const result = fixture.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect(result.status).toBe(0);
      expect(result.updateUris).toHaveLength(2);
      expect(result.updateUris[1]).toBe(
        "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
      );
    });

    test("ignores a disabled stanza referencing the mirror list when discovering fallback", () => {
      const fixture = aptFixture({
        "apt-mirrors.txt": "http://azure.archive.ubuntu.com/ubuntu/\n",
        "sources.list.d/ubuntu.sources":
          "Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: resolute\nComponents: main\nEnabled: no\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n\nTypes: deb\nURIs: http://archive.ubuntu.com/ubuntu/\nSuites: resolute resolute-updates\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
      });

      const result = fixture.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect({
        status: result.status,
        mentionsNoFallback: result.stderr.includes(
          "no runner image fallback mirror available",
        ),
        usedAzure: result.updateUris.some((entry) =>
          entry.includes("azure.archive.ubuntu.com"),
        ),
      }).toEqual({
        status: 100,
        mentionsNoFallback: true,
        usedAzure: false,
      });
    });

    test("ignores a disabled stanza with a direct Azure URI when discovering fallback", () => {
      const fixture = aptFixture({
        "sources.list.d/ubuntu.sources":
          "Types: deb\nURIs: http://azure.archive.ubuntu.com/ubuntu/\nSuites: resolute\nComponents: main\nEnabled: no\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n\nTypes: deb\nURIs: http://archive.ubuntu.com/ubuntu/\nSuites: resolute\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
      });

      const result = fixture.run({
        script: "install-postgresql-client.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect({
        status: result.status,
        mentionsNoFallback: result.stderr.includes(
          "no runner image fallback mirror available",
        ),
        usedAzure: result.updateUris.some((entry) =>
          entry.includes("azure.archive.ubuntu.com"),
        ),
      }).toEqual({
        status: 100,
        mentionsNoFallback: true,
        usedAzure: false,
      });
    });

    test("skips mirror-list entries with unsupported restrictions and selects an unrestricted priority entry", () => {
      const fixture = aptFixture({
        "apt-mirrors.txt":
          "http://suite-only.example.org/ubuntu/ suite:resolute\nhttp://arch-only.example.org/ubuntu/ arch:amd64\nhttp://azure.archive.ubuntu.com/ubuntu/ priority:1\n",
        "sources.list.d/ubuntu.sources":
          runnerImageAptFiles["sources.list.d/ubuntu.sources"],
      });

      const result = fixture.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect(result.status).toBe(0);
      expect(result.updateUris).toHaveLength(2);
      expect(result.updateUris[1]).toBe(
        "http://azure.archive.ubuntu.com/ubuntu/ http://azure.archive.ubuntu.com/ubuntu/",
      );
    });

    test("reports no fallback when every mirror-list entry carries unsupported restrictions", () => {
      const fixture = aptFixture({
        "apt-mirrors.txt":
          "http://suite-only.example.org/ubuntu/ suite:resolute\nhttp://arch-only.example.org/ubuntu/ arch:amd64\n",
        "sources.list.d/ubuntu.sources":
          runnerImageAptFiles["sources.list.d/ubuntu.sources"],
      });

      const result = fixture.run({
        script: "install-postgresql-client.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
      });

      expect({
        status: result.status,
        mentionsNoFallback: result.stderr.includes(
          "no runner image fallback mirror available",
        ),
        usedRestricted: result.updateUris.some((entry) =>
          entry.includes("suite-only.example.org"),
        ),
      }).toEqual({
        status: 100,
        mentionsNoFallback: true,
        usedRestricted: false,
      });
    });

    test.each([
      "https://mirror.example/ubuntu?secret",
      "https://mirror.example/ubuntu?sig=abc",
      "https://mirror.example/ubuntu#frag",
    ])(
      "rejects mirror URI %s containing a query or fragment and never echoes it",
      (mirrorUri) => {
        const fixture = aptFixture({
          "apt-mirrors.txt": `${mirrorUri}\n`,
          "sources.list.d/ubuntu.sources":
            runnerImageAptFiles["sources.list.d/ubuntu.sources"],
        });

        const result = fixture.run({
          unreachableHosts: [
            "archive.ubuntu.com",
            "security.ubuntu.com",
            "mirror.example",
          ],
        });

        const output = `${result.stdout}\n${result.stderr}`;

        expect({
          status: result.status,
          echoedMirror: output.includes(mirrorUri),
          echoedToken:
            output.includes("?secret") ||
            output.includes("sig=abc") ||
            output.includes("#frag"),
          mentionsNoFallback: result.stderr.includes(
            "no runner image fallback mirror available",
          ),
        }).toEqual({
          status: 100,
          echoedMirror: false,
          echoedToken: false,
          mentionsNoFallback: true,
        });
      },
    );

    test("hands a path-bearing fallback mirror to apt while printing only scheme and host in script diagnostics", () => {
      const mirrorUri = "https://mirror.example.org/opaque-token-123/ubuntu";

      const fixture = aptFixture({
        "apt-mirrors.txt": `${mirrorUri}\n`,
        "sources.list.d/ubuntu.sources":
          runnerImageAptFiles["sources.list.d/ubuntu.sources"],
      });

      const result = fixture.run({
        script: "install-canvas-deps.sh",
        unreachableHosts: ["archive.ubuntu.com", "security.ubuntu.com"],
        installStatuses: [100, 100],
      });

      const scriptLines = `${result.stdout}\n${result.stderr}`
        .split("\n")
        .filter((line) => /^apt-get (update|install) /.test(line));

      expect(result.status).toBe(100);
      expect(result.updateUris[1]).toContain(mirrorUri);
      expect(scriptLines.length).toBeGreaterThan(0);
      expect(
        scriptLines.some((line) =>
          line.includes("(https://mirror.example.org)"),
        ),
      ).toBe(true);
      expect(
        scriptLines.some(
          (line) =>
            line.includes("opaque-token-123") || line.includes("/ubuntu"),
        ),
      ).toBe(false);
    });

    test("prints only scheme and host in its own warning when a credentialed third-party feed handed to apt fails", () => {
      const fixture = aptFixture({
        ...runnerImageAptFiles,
        "sources.list.d/partner.list":
          "deb https://ci-user:top-secret-token@partner.example.org/private/apt resolute main\n",
      });

      const result = fixture.run({
        script: "install-postgresql-client.sh",
        unreachableHosts: ["partner.example.org"],
      });

      const warningLines = result.stderr
        .split("\n")
        .filter((line) => line.startsWith("Warning: "));

      expect(result.status).toBe(0);
      expect(result.updateUris[0]).toContain(
        "https://ci-user:top-secret-token@partner.example.org/private/apt",
      );
      expect(warningLines).toHaveLength(1);
      expect(warningLines[0]).toContain("https://partner.example.org");
      expect(warningLines[0]).not.toContain("top-secret-token");
      expect(warningLines[0]).not.toContain("ci-user");
      expect(warningLines[0]).not.toContain("/private/apt");
    });

    test.each([
      [
        "install-canvas-deps.sh",
        "deb822 PPA file",
        "sources.list.d/ubuntu-toolchain-r-ubuntu-test-noble.sources",
        "Types: deb\nURIs: https://ppa.launchpadcontent.net/ubuntu-toolchain-r/test/ubuntu\nSuites: noble\nComponents: main\nSigned-By: /etc/apt/keyrings/ubuntu-toolchain-r-ppa.gpg\n",
      ],
      [
        "install-canvas-deps.sh",
        "one-line PPA file",
        "sources.list.d/ubuntu-toolchain-r-ubuntu-test-noble.list",
        "deb [signed-by=/etc/apt/keyrings/ubuntu-toolchain-r-ppa.gpg] https://ppa.launchpadcontent.net/ubuntu-toolchain-r/test/ubuntu noble main\n",
      ],
      [
        "install-postgresql-client.sh",
        "deb822 PPA file",
        "sources.list.d/ubuntu-toolchain-r-ubuntu-test-noble.sources",
        "Types: deb\nURIs: https://ppa.launchpadcontent.net/ubuntu-toolchain-r/test/ubuntu\nSuites: noble\nComponents: main\nSigned-By: /etc/apt/keyrings/ubuntu-toolchain-r-ppa.gpg\n",
      ],
      [
        "install-postgresql-client.sh",
        "one-line PPA file",
        "sources.list.d/ubuntu-toolchain-r-ubuntu-test-noble.list",
        "deb [signed-by=/etc/apt/keyrings/ubuntu-toolchain-r-ppa.gpg] https://ppa.launchpadcontent.net/ubuntu-toolchain-r/test/ubuntu noble main\n",
      ],
    ] as const)(
      "%s warns, exits 0, and installs when a third-party %s whose name starts with ubuntu fails",
      (script, _label, filePath, fileContents) => {
        const fixture = aptFixture({
          ...runnerImageAptFiles,
          [filePath]: fileContents,
        });

        const result = fixture.run({
          script,
          unreachableHosts: ["ppa.launchpadcontent.net"],
        });

        expect({
          status: result.status,
          updateCount: result.updateUris.length,
          installCount: result.installUris.length,
          warnsUnrelated: result.stderr.includes(
            "Warning: apt-get update reported failure(s) only for unrelated source(s) (https://ppa.launchpadcontent.net); Ubuntu indexes refreshed",
          ),
        }).toEqual({
          status: 0,
          updateCount: 1,
          installCount: 1,
          warnsUnrelated: true,
        });
      },
    );

    test.each([
      [
        "sources.list",
        "deb https://regional.mirror.example/ubuntu noble main\n",
      ],
      [
        "sources.list.d/ubuntu.list",
        "deb https://regional.mirror.example/ubuntu noble main\n",
      ],
      [
        "sources.list.d/ubuntu.sources",
        "Types: deb\nURIs: https://regional.mirror.example/ubuntu\nSuites: noble\nComponents: main\n",
      ],
      [
        "sources.list.d/custom-mirror.sources",
        "Types: deb\nURIs: https://regional.mirror.example/ubuntu\nSuites: noble\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
      ],
      [
        "sources.list.d/custom-mirror.list",
        "deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://regional.mirror.example/ubuntu noble main\n",
      ],
      [
        "sources.list.d/custom-mirror-arch.list",
        "deb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://regional.mirror.example/ubuntu noble main\n",
      ],
    ] as const)(
      "still treats %s as an Ubuntu source when its regional mirror fails",
      (filePath, fileContents) => {
        const fixture = aptFixture({
          [filePath]: fileContents,
        });

        const result = fixture.run({
          script: "prepare-apt.sh",
          unreachableHosts: ["regional.mirror.example"],
        });

        expect({
          status: result.status,
          updateCount: result.updateUris.length,
          warnsUnrelated: result.stderr.includes("unrelated source(s)"),
        }).toEqual({
          status: 100,
          updateCount: 2,
          warnsUnrelated: false,
        });
      },
    );

    test.each([
      [
        "install-canvas-deps.sh",
        "deb822 vendor keyring file",
        "sources.list.d/vendor.sources",
        "Types: deb\nURIs: https://vendor.example.com/apt\nSuites: noble\nComponents: main\nSigned-By: /etc/apt/keyrings/vendor-ubuntu-archive-keyring.gpg\n",
      ],
      [
        "install-canvas-deps.sh",
        "deb822 vendor continuation keyring file",
        "sources.list.d/vendor-cont.sources",
        "Types: deb\nURIs: https://vendor.example.com/apt\nSuites: noble\nComponents: main\nSigned-By:\n /etc/apt/keyrings/notubuntu-keyring.gpg\n",
      ],
      [
        "install-canvas-deps.sh",
        "one-line vendor keyring file",
        "sources.list.d/vendor.list",
        "deb [arch=amd64 signed-by=/etc/apt/keyrings/acme-ubuntu-keyring.asc] https://vendor.example.com/apt noble main\n",
      ],
      [
        "install-postgresql-client.sh",
        "deb822 vendor keyring file",
        "sources.list.d/vendor.sources",
        "Types: deb\nURIs: https://vendor.example.com/apt\nSuites: noble\nComponents: main\nSigned-By: /etc/apt/keyrings/vendor-ubuntu-archive-keyring.gpg\n",
      ],
      [
        "install-postgresql-client.sh",
        "deb822 vendor continuation keyring file",
        "sources.list.d/vendor-cont.sources",
        "Types: deb\nURIs: https://vendor.example.com/apt\nSuites: noble\nComponents: main\nSigned-By:\n /etc/apt/keyrings/notubuntu-keyring.gpg\n",
      ],
      [
        "install-postgresql-client.sh",
        "one-line vendor keyring file",
        "sources.list.d/vendor.list",
        "deb [arch=amd64 signed-by=/etc/apt/keyrings/acme-ubuntu-keyring.asc] https://vendor.example.com/apt noble main\n",
      ],
    ] as const)(
      "%s warns, exits 0, and installs when a third-party %s whose keyring name merely contains ubuntu-keyring fails",
      (script, _label, filePath, fileContents) => {
        const fixture = aptFixture({
          ...runnerImageAptFiles,
          [filePath]: fileContents,
        });

        const result = fixture.run({
          script,
          unreachableHosts: ["vendor.example.com"],
        });

        expect({
          status: result.status,
          updateCount: result.updateUris.length,
          installCount: result.installUris.length,
          warnsUnrelated: result.stderr.includes(
            "Warning: apt-get update reported failure(s) only for unrelated source(s) (https://vendor.example.com); Ubuntu indexes refreshed",
          ),
        }).toEqual({
          status: 0,
          updateCount: 1,
          installCount: 1,
          warnsUnrelated: true,
        });
      },
    );
  },
);
