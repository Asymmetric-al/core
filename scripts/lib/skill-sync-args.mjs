export function parseSyncArgs(argv) {
  let parsedRoot = null;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (argument === "--help" || argument === "-h") {
      return { help: true, repoRoot: parsedRoot };
    }

    if (argument === "--repo-root") {
      const value = argv[index + 1];

      if (!value || value.startsWith("-")) {
        throw new Error("Unknown argument: --repo-root requires a path");
      }

      parsedRoot = value;
      index += 1;
      continue;
    }

    if (argument.startsWith("--repo-root=")) {
      parsedRoot = argument.slice("--repo-root=".length);

      if (!parsedRoot) {
        throw new Error("Unknown argument: --repo-root requires a path");
      }

      continue;
    }

    throw new Error(`Unknown argument: ${argument}`);
  }

  return { help: false, repoRoot: parsedRoot };
}
