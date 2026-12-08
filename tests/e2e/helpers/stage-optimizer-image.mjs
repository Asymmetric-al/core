import { copyFile } from "node:fs/promises";

await copyFile(
  new URL("../fixtures/test-image.png", import.meta.url),
  new URL(
    "../../../apps/donor/.next/static/media/optimizer-control.png",
    import.meta.url,
  ),
);
