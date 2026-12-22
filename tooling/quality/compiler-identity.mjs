import {
  accessSync,
  constants,
  existsSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";

export function compilerShim(root, name, platform = process.platform) {
  return path.join(
    root,
    "node_modules/.bin",
    platform === "win32" ? `${name}.exe` : name,
  );
}

export function resolveCompilerCommand(
  root,
  name,
  platform = process.platform,
) {
  const bin = path.join(root, "node_modules", ".bin", name);

  if (platform !== "win32") {
    return existsSync(bin) ? realpathSync(bin) : null;
  }

  if (
    !statSync(`${bin}.exe`, { throwIfNoEntry: false })?.isFile() ||
    !statSync(`${bin}.bunx`, { throwIfNoEntry: false })?.isFile()
  ) {
    return null;
  }

  const shim = readFileSync(`${bin}.bunx`);

  if (shim.length < 16 || shim.length % 2) {
    return null;
  }

  const flags = shim.readUInt16LE(shim.length - 2);

  if ((flags & ~8) !== ((2739 << 4) | 7)) {
    return null;
  }

  const targetBytes = shim.readUInt32LE(shim.length - 10);
  const launcherBytes = shim.readUInt32LE(shim.length - 6);

  if (
    !targetBytes ||
    targetBytes % 2 ||
    launcherBytes !== 10 ||
    targetBytes + 4 + launcherBytes + 10 !== shim.length
  ) {
    return null;
  }

  if (
    shim.toString("utf16le", targetBytes, targetBytes + 4) !== '"\0' ||
    shim.toString("utf16le", targetBytes + 4, targetBytes + 14) !== "node "
  ) {
    return null;
  }

  const target = shim.toString("utf16le", 0, targetBytes);

  if (
    /["\0]/.test(target) ||
    Boolean(flags & 8) !== path.win32.isAbsolute(target)
  ) {
    return null;
  }

  const resolved = path.resolve(
    root,
    "node_modules",
    target.replaceAll("\\", path.sep),
  );

  return existsSync(resolved) ? realpathSync(resolved) : null;
}

export function resolveLintBackend(root, platform = process.platform) {
  const directory = realpathSync(path.join(root, "node_modules/tsrs"));

  const manifest = JSON.parse(
    readFileSync(path.join(directory, "package.json"), "utf-8"),
  );

  const expected = path.join(directory, "bin/tsrs-lint");

  if (
    manifest.name !== "tsrs" ||
    manifest.bin?.["tsrs-lint"] !== "./bin/tsrs-lint"
  ) {
    throw new Error("TSRS must declare tsrs-lint as ./bin/tsrs-lint");
  }

  if (
    resolveCompilerCommand(root, "tsrs-lint", platform) !== expected ||
    !statSync(expected, { throwIfNoEntry: false })?.isFile()
  ) {
    throw new Error(`tsrs-lint must resolve to ${expected}`);
  }

  if (platform !== "win32") {
    accessSync(expected, constants.X_OK);
  }

  return compilerShim(root, "tsrs-lint", platform);
}
