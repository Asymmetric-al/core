#!/usr/bin/env node
import { homedir } from "node:os";
import process from "node:process";

import { run } from "./run";

const line = (stream: NodeJS.WriteStream) => (text: string) => {
  stream.write(`${text}\n`);
};

process.exitCode = await run(process.argv.slice(2), {
  fetch,
  out: line(process.stdout),
  err: line(process.stderr),
  env: process.env,
  home: homedir(),
});
