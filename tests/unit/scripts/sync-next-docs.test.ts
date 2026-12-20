import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  rmdir,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, assert, expect, it } from "vitest";

import {
  FALLBACK_DIRECTORY,
  resolveInstalledNextDocs,
  runNextDocsSync,
} from "../../../scripts/sync-next-docs.mjs";

const repo = process.cwd();
const roots: string[] = [];

async function tree(files: Record<string, string>) {
  const root = await mkdtemp(path.join(tmpdir(), "next-docs-sync-test-"));
  roots.push(root);

  for (const [relative, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await writeFile(path.join(root, relative), content);
  }

  return root;
}

async function snapshot(root: string, relative = ""): Promise<string[]> {
  const entries: string[] = [];

  for (const entry of await readdir(path.join(root, relative), {
    withFileTypes: true,
  })) {
    const child = path.posix.join(relative, entry.name);

    if (entry.isDirectory()) {
      entries.push(...(await snapshot(root, child)));
    } else {
      entries.push(
        `${child}\n${await readFile(path.join(root, child), "utf-8")}`,
      );
    }
  }

  return entries.sort();
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("Next.js fallback docs sync", () => {
  it("reports changed, missing and stale pages without writing in check mode", async () => {
    const installedRoot = await tree({
      "index.md": "# Index\n",
      "01-app/error.md": "error: unknown\n",
      "01-app/new-page.md": "new\n",
    });

    const fallbackRoot = await tree({
      "index.mdx": "# Index\n",
      "01-app/error.mdx": "error: Error\n",
      "01-app/removed.mdx": "gone upstream\n",
    });

    const before = await snapshot(fallbackRoot);

    const result = await runNextDocsSync({
      installedRoot,
      fallbackRoot,
      version: "0.0.0-test",
      write: false,
    });

    expect(result.ok).toBe(false);
    expect(result.changed).toEqual(["01-app/error.mdx"]);
    expect(result.missing).toEqual(["01-app/new-page.mdx"]);
    expect(result.stale).toEqual(["01-app/removed.mdx"]);
    expect(result.message).toContain("node scripts/sync-next-docs.mjs --write");
    expect(result.message).toContain("0.0.0-test");
    await expect(snapshot(fallbackRoot)).resolves.toEqual(before);
  });

  // A linked page would be read as missing and then written through, so the
  // repair command could overwrite a file outside the mirror.
  it.skipIf(process.platform === "win32")(
    "refuses a linked page instead of writing through it",
    async () => {
      const installedRoot = await tree({ "index.md": "# Index\n" });
      const outside = await tree({ "target.txt": "keep me\n" });
      const fallbackRoot = await tree({});
      await symlink(
        path.join(outside, "target.txt"),
        path.join(fallbackRoot, "index.mdx"),
      );

      await expect(
        runNextDocsSync({
          installedRoot,
          fallbackRoot,
          version: "0.0.0-test",
          write: true,
        }),
      ).rejects.toThrow(/not a regular file/);
      await expect(
        readFile(path.join(outside, "target.txt"), "utf-8"),
      ).resolves.toBe("keep me\n");
    },
  );

  it("writes an exact mirror that keeps the .mdx extension", async () => {
    const installedRoot = await tree({
      "index.md": "# Index\n",
      "01-app/error.md": "error: unknown\n",
      "01-app/new-page.md": "new\n",
    });

    const fallbackRoot = await tree({
      "index.mdx": "# Index\n",
      "01-app/error.mdx": "error: Error\n",
      "01-app/removed.mdx": "gone upstream\n",
    });

    const written = await runNextDocsSync({
      installedRoot,
      fallbackRoot,
      version: "0.0.0-test",
      write: true,
    });

    expect(written.ok).toBe(true);
    await expect(snapshot(fallbackRoot)).resolves.toEqual([
      "01-app/error.mdx\nerror: unknown\n",
      "01-app/new-page.mdx\nnew\n",
      "index.mdx\n# Index\n",
    ]);

    const checked = await runNextDocsSync({
      installedRoot,
      fallbackRoot,
      version: "0.0.0-test",
      write: false,
    });

    expect(checked).toMatchObject({
      ok: true,
      changed: [],
      missing: [],
      stale: [],
      pages: 3,
    });
  });

  it("treats line-ending differences as equal and writes LF", async () => {
    const installedRoot = await tree({ "index.md": "one\r\ntwo\r\n" });
    const fallbackRoot = await tree({ "index.mdx": "one\ntwo\n" });

    await expect(
      runNextDocsSync({
        installedRoot,
        fallbackRoot,
        version: "0.0.0-test",
        write: false,
      }),
    ).resolves.toMatchObject({ ok: true });

    await writeFile(path.join(fallbackRoot, "index.mdx"), "stale\n");
    await runNextDocsSync({
      installedRoot,
      fallbackRoot,
      version: "0.0.0-test",
      write: true,
    });
    await expect(
      readFile(path.join(fallbackRoot, "index.mdx"), "utf-8"),
    ).resolves.toBe("one\ntwo\n");
  });

  // Windows and default macOS checkouts resolve both spellings of a case-only
  // rename to one physical file, which keeps the spelling it was created with.
  // This file system behaves that way on any host and records each operation.
  function caseInsensitiveFileSystem(fallbackRoot: string) {
    const operations: string[] = [];

    // Resolve every component below the root to the spelling already on disk.
    const physical = async (file: string) => {
      let current = fallbackRoot;

      for (const part of path.relative(fallbackRoot, file).split(path.sep)) {
        const match = existsSync(current)
          ? (await readdir(current)).find(
              (entry) => entry.toLowerCase() === part.toLowerCase(),
            )
          : undefined;

        current = path.join(current, match ?? part);
      }

      return current;
    };

    const label = (file: string) =>
      path.relative(fallbackRoot, file).split(path.sep).join("/");

    return {
      operations,
      fileSystem: {
        mkdir: async (directory: string, options: { recursive: true }) =>
          await mkdir(await physical(directory), options),
        rm: async (file: string) => {
          operations.push(`rm ${label(file)}`);
          await rm(await physical(file));
        },
        rmdir: async (directory: string) => {
          operations.push(`rmdir ${label(directory)}`);
          await rmdir(await physical(directory));
        },
        writeFile: async (file: string, data: string, encoding: "utf-8") => {
          operations.push(`write ${label(file)}`);
          await writeFile(await physical(file), data, encoding);
        },
      },
    };
  }

  it("removes the stale spelling before writing a case-only rename", async () => {
    const installedRoot = await tree({
      "index.md": "# Index\n",
      "01-app/guide.md": "guide\n",
    });

    const fallbackRoot = await tree({
      "index.mdx": "# Index\n",
      "01-app/Guide.mdx": "old guide\n",
    });

    const { operations, fileSystem } = caseInsensitiveFileSystem(fallbackRoot);

    const result = await runNextDocsSync({
      installedRoot,
      fallbackRoot,
      version: "0.0.0-test",
      write: true,
      fileSystem,
    });

    expect(operations).toEqual([
      "rm 01-app/Guide.mdx",
      "rmdir 01-app",
      "write 01-app/guide.mdx",
    ]);
    expect(result.ok).toBe(true);
    await expect(snapshot(fallbackRoot)).resolves.toEqual([
      "01-app/guide.mdx\nguide\n",
      "index.mdx\n# Index\n",
    ]);
  });

  // A directory keeps the spelling it was created with, so a case-only
  // directory rename converges only if the emptied old directory goes first.
  it("recreates a directory renamed only by case", async () => {
    const installedRoot = await tree({
      "index.md": "# Index\n",
      "01-app/guide.md": "guide\n",
    });

    const fallbackRoot = await tree({
      "index.mdx": "# Index\n",
      "01-App/guide.mdx": "guide\n",
    });

    const { fileSystem } = caseInsensitiveFileSystem(fallbackRoot);

    const result = await runNextDocsSync({
      installedRoot,
      fallbackRoot,
      version: "0.0.0-test",
      write: true,
      fileSystem,
    });

    expect(result.ok).toBe(true);
    await expect(snapshot(fallbackRoot)).resolves.toEqual([
      "01-app/guide.mdx\nguide\n",
      "index.mdx\n# Index\n",
    ]);
  });

  it("keeps a stale page's directory while other pages still use it", async () => {
    const installedRoot = await tree({ "01-app/kept.md": "kept\n" });

    const fallbackRoot = await tree({
      "01-app/kept.mdx": "kept\n",
      "01-app/removed.mdx": "gone\n",
    });

    const result = await runNextDocsSync({
      installedRoot,
      fallbackRoot,
      version: "0.0.0-test",
      write: true,
    });

    expect(result.ok).toBe(true);
    await expect(snapshot(fallbackRoot)).resolves.toEqual([
      "01-app/kept.mdx\nkept\n",
    ]);
  });

  it("fails write mode when the rewritten fallback still does not match", async () => {
    const installedRoot = await tree({
      "index.md": "# Index\n",
      "01-app/new-page.md": "new\n",
    });

    const fallbackRoot = await tree({ "index.mdx": "# Index\n" });

    const result = await runNextDocsSync({
      installedRoot,
      fallbackRoot,
      version: "0.0.0-test",
      write: true,
      // A write that never lands, as when another spelling swallows it.
      fileSystem: { mkdir, rm, rmdir, writeFile: async () => {} },
    });

    expect(result.ok).toBe(false);
    expect(result.missing).toEqual(["01-app/new-page.mdx"]);
    expect(result.message).toMatch(/still does not match/);
  });

  it("fails instead of mirroring an empty or missing install", async () => {
    const fallbackRoot = await tree({ "index.mdx": "# Index\n" });
    const before = await snapshot(fallbackRoot);

    await expect(
      runNextDocsSync({
        installedRoot: path.join(fallbackRoot, "does-not-exist"),
        fallbackRoot,
        version: "0.0.0-test",
        write: true,
      }),
    ).rejects.toThrow(/Installed Next\.js docs not found/);
    await expect(snapshot(fallbackRoot)).resolves.toEqual(before);
  });
});

describe("committed Next.js fallback", () => {
  const installed = resolveInstalledNextDocs(repo);

  // A worktree without dependencies has nothing to compare against. CI always
  // installs, so a missing install there must fail rather than skip the check.
  it("has an installed copy to compare against in CI", () => {
    if (!process.env.CI) {
      return;
    }

    assert.isNotNull(installed);
    expect(existsSync(installed.docsRoot)).toBe(true);
  });

  it.runIf(installed !== null && existsSync(installed.docsRoot))(
    "matches the docs bundled with the installed next package",
    async () => {
      assert.isNotNull(installed);
      const version: unknown = installed.version;
      assert.isString(version);

      const result = await runNextDocsSync({
        installedRoot: installed.docsRoot,
        fallbackRoot: path.join(repo, FALLBACK_DIRECTORY),
        version,
        write: false,
      });

      expect(result.message).toContain(version);
      expect(
        {
          changed: result.changed,
          missing: result.missing,
          stale: result.stale,
        },
        result.message,
      ).toEqual({ changed: [], missing: [], stale: [] });
    },
  );
});
