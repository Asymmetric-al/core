import { execFileSync } from "node:child_process";

import { z } from "zod";

export async function wholeOf(chunks: AsyncIterable<Uint8Array>) {
  const all: Uint8Array[] = [];

  for await (const chunk of chunks) {
    all.push(chunk);
  }

  return Buffer.concat(all);
}

export const readRegions = (csv: Buffer) =>
  z.array(z.record(z.string(), z.string())).parse(
    JSON.parse(
      execFileSync(
        "python3",
        [
          "-I",
          "-c",
          `
import csv, io, json, sys
text=sys.stdin.buffer.read().decode("utf-8-sig")
json.dump(list(csv.DictReader(io.StringIO(text, newline=""), strict=True)),sys.stdout)
`,
        ],
        { input: csv, encoding: "utf-8" },
      ),
    ),
  );

const READ_BACK = `
import csv, hashlib, io, json, sys, zipfile
raw = sys.stdin.buffer.read()
with zipfile.ZipFile(io.BytesIO(raw)) as z:
    assert z.testzip() is None
    names = z.namelist()
    manifest = json.loads(z.read(names[0]))
    assert names == ["manifest.json"] + [f["name"] for f in manifest["files"]]
    files = {}
    for f in manifest["files"]:
        data = z.read(f["name"])
        assert hashlib.sha256(data).hexdigest() == f["sha256"], f["name"]
        assert len(data) == f["bytes"], f["name"]
        text = data.decode("utf-8-sig")
        assert text.endswith("\\r\\n"), f["name"]
        rows = list(csv.DictReader(io.StringIO(text, newline=""), strict=True))
        assert all(None not in r and None not in r.values() for r in rows), f["name"]
        assert len(rows) == f["rows"], f["name"]
        files[f["name"]] = rows
    json.dump({"sha256": hashlib.sha256(raw).hexdigest(), "manifest": manifest, "files": files}, sys.stdout)
`;

const readBackSchema = z.object({
  sha256: z.string(),
  manifest: z.looseObject({
    files: z.array(
      z.looseObject({
        name: z.string(),
        control_totals: z.record(z.string(), z.string()),
      }),
    ),
  }),
  files: z.record(z.string(), z.array(z.record(z.string(), z.string()))),
});

export const readBack = (zip: Buffer) =>
  readBackSchema.parse(
    JSON.parse(
      execFileSync("python3", ["-I", "-c", READ_BACK], {
        input: zip,
        encoding: "utf-8",
        maxBuffer: 1024 ** 3,
      }),
    ),
  );
