import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "vitest";

const script = path.resolve("scripts/ci/plan-measures.py");
const python = process.platform === "win32" ? "python" : "python3";

test("keeps missing local evidence distinct from a measured zero and counts waits across midnight", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "plan-measures-"));

  try {
    const code =
      'import runpy, sys; from datetime import date; from pathlib import Path; m=runpy.run_path(sys.argv[1]); m["local_measures"](date(2020,1,1),Path(sys.argv[2]))';

    const run = () =>
      spawnSync(python, ["-c", code, script, dir], { encoding: "utf-8" });

    expect(run().stdout).toContain("unavailable");
    mkdirSync(path.join(dir, "handoffs"));
    mkdirSync(path.join(dir, "tmp/push-logs"), { recursive: true });
    writeFileSync(path.join(dir, "handoffs/first.md"), "A test passed alone.");
    writeFileSync(
      path.join(dir, "handoffs/second.md"),
      "All local tests passed.",
    );
    writeFileSync(
      path.join(dir, "tmp/push-logs/a.log"),
      "=== push branch (23:55:00)\nattempt 1: head abc123 load 7 at 00:08",
    );
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("1 of 2");
    expect(result.stdout).toContain("1 of 1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects invalid sample sizes before contacting GitHub", () => {
  const result = spawnSync(
    python,
    [script, "--since", "2026-12-02", "--runs", "0"],
    { encoding: "utf-8" },
  );

  expect(result.status).toBe(2);
  expect(result.stderr).toContain("positive");
});

test("uses the first actual gate outcome even when a workflow later passed", () => {
  const fixture = [
    "import runpy,sys",
    "from datetime import date",
    "f=runpy.run_path(sys.argv[1])['gate_measure']",
    "def pages(url,key):",
    " if 'workflows' in url: return [{'id':1,'created_at':'2026-12-02T00:00:00Z','status':'completed','conclusion':'success','run_attempt':1},{'id':2,'created_at':'2026-12-02T00:00:00Z','status':'completed','conclusion':'success','run_attempt':2}]",
    " assert '/attempts/1/jobs' in url",
    " return [{'name':'ci-gate','conclusion':'skipped' if 'runs/1/' in url else 'failure'}]",
    "f.__globals__['pages']=pages",
    "f(date(2026,12,2))",
  ].join("\n");

  const run = spawnSync(python, ["-c", fixture, script], { encoding: "utf-8" });
  expect(run.status).toBe(0);
  expect(run.stdout).toContain("1 of 1 (100.0%)");
  expect(run.stdout).toContain("1 missing/cancelled");
});

test("counts a cancelled gate with GitHub's job deadline annotation as a failed first attempt", () => {
  const fixture = [
    "import runpy,sys",
    "from datetime import date",
    "measure=runpy.run_path(sys.argv[1])['gate_measure']",
    "def pages(url,key=None):",
    " if 'workflows' in url: return [{'id':i,'created_at':'2026-12-02T00:00:00Z','status':'completed'} for i in (1,2)]",
    " if url.endswith('/jobs'): return [{'id':int(url.split('/')[2]),'name':'ci-gate','conclusion':'cancelled'}]",
    " if url=='check-runs/1/annotations': return [{'annotation_level':'failure','path':'.github','message':'The job has exceeded the maximum execution time of 5m0s'}]",
    " assert url=='check-runs/2/annotations'",
    " return [{'annotation_level':'failure','path':'.github','message':'The operation was canceled.'}]",
    "measure.__globals__['pages']=pages",
    "measure(date(2026,12,2))",
  ].join("\n");

  const result = spawnSync(python, ["-c", fixture, script], {
    encoding: "utf-8",
  });

  expect(result.status).toBe(0);
  expect(result.stdout).toContain("1 of 1 (100.0%)");
  expect(result.stdout).toContain("1 missing/cancelled");
});

test("reports the oldest date covered when the gate query hits GitHub's cap", () => {
  const fixture = [
    "import runpy,sys",
    "from datetime import date",
    "f=runpy.run_path(sys.argv[1])['gate_measure']",
    "def pages(url,key):",
    " for i in range(1000): yield {'created_at':'2026-12-02T00:00:00Z' if i<999 else '2026-12-01T12:34:00Z','status':'in_progress'}",
    " raise AssertionError('asked for page eleven')",
    "f.__globals__['pages']=pages",
    "f(date(2026,11,1))",
  ].join("\n");

  const result = spawnSync(python, ["-c", fixture, script], {
    encoding: "utf-8",
  });

  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toMatch(/1,?000/);
  expect(result.stdout).toContain("2026-12-01");
});

test("times split browser rounds through the last finish only when every job succeeds", () => {
  const fixture = [
    "import runpy,sys",
    "from datetime import date",
    "f=runpy.run_path(sys.argv[1])['job_measures']",
    "start='2026-12-01T00:00:00Z'",
    "def job(name,minutes,conclusion='success'):",
    " finish=f'2026-12-01T00:{minutes:02}:00Z' if minutes else None",
    " return dict(name=name,created_at=start,started_at=start,completed_at=finish,conclusion=conclusion)",
    "main,cms,data='test-e2e','test-e2e-cms','test-e2e-data-tools'",
    "rounds=[",
    " [job(main,10),job(cms,20)],",
    " [job(cms,15),job(main,30)],",
    " [job(main,10),job(cms,20),job(data,40)],",
    " [job(main,10),job(cms,20),job(data,40,'failure')],",
    " [job(main,10),job(cms,20),job(f'{data} (1)',40),job(f'{data} (2)',50),job(f'{data} (3)',45)],",
    " [job(main,10),job(cms,20),job(f'{data} (1)',40),job(f'{data} (2)',50,'failure')],",
    " [job(main,10),job(cms,20,'failure')],",
    " [job(main,10),job(cms,None,'skipped')],",
    " [job(main,10),job(cms,None)],",
    " [job(main,10,'failure'),job(cms,20)],",
    " [job(cms,20)],",
    "]",
    "def gh(*args):",
    " return [dict(databaseId=i,attempt=1,workflowName='CI Integration',createdAt=start) for i in range(len(rounds))]",
    "def pages(url,key):",
    " return iter(rounds[int(url.split('/')[2])])",
    "f.__globals__.update(gh=gh,pages=pages)",
    "f(date(2026,12,1),len(rounds))",
  ].join("\n");

  const result = spawnSync(python, ["-c", fixture, script], {
    encoding: "utf-8",
  });

  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("35.0 minutes (4 runs)");
});

test("excludes rerun waits from the browser-round duration", () => {
  const fixture = [
    "import runpy,sys",
    "from datetime import date",
    "f=runpy.run_path(sys.argv[1])['job_measures']",
    "def gh(*args):",
    " assert 'attempt' in args[-1].split(',')",
    " return [{'databaseId':i,'attempt':i,'workflowName':'CI Integration','createdAt':'2026-12-01T00:00:00Z'} for i in (1,2)]",
    "def pages(url,key):",
    " return [{'name':'test-e2e','created_at':'2026-12-01T00:00:00Z','started_at':'2026-12-01T00:00:01Z','conclusion':'success','completed_at':'2026-12-01T00:15:00Z' if '/1/' in url else '2026-12-02T04:30:00Z'}]",
    "f.__globals__.update(gh=gh,pages=pages)",
    "f(date(2026,12,1),2)",
  ].join("\n");

  const result = spawnSync(python, ["-c", fixture, script], {
    encoding: "utf-8",
  });

  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("15.0 minutes (1 runs)");
});
