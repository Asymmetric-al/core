import { runCommand } from "./process.mjs";
import { repoRoot } from "./paths.mjs";

export default function verifyBeforeBrowser() {
  runCommand(
    "verify strict local CMS before opening a browser",
    "bun",
    ["run", "cms:local:verify"],
    { cwd: repoRoot },
  );
}
