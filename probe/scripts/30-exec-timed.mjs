// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
#!/usr/bin/env node
// Probe #4: `codex exec --json` with per-line millisecond timestamps.
// Usage: node 30-exec-timed.mjs <label> [extra codex exec args...]
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const LOGS = path.join(ROOT, "logs");
mkdirSync(LOGS, { recursive: true });

const label = process.argv[2] || "exec";
const extra = process.argv.slice(3);
const t0 = Date.now();
const child = spawn(
  "codex",
  ["exec", "--json", "--skip-git-repo-check", "-s", "read-only", ...extra, process.env.PROBE_PROMPT || "reply with exactly: PONG"],
  { cwd: path.join(ROOT, "scratch"), stdio: ["ignore", "pipe", "pipe"] },
);

const events = [];
let buf = "";
let stderr = "";
child.stdout.on("data", (c) => {
  buf += c.toString("utf8");
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    events.push({ tMs: Date.now() - t0, line });
    console.log(String(Date.now() - t0).padStart(6) + "ms  " + line.slice(0, 400));
  }
});
child.stderr.on("data", (c) => {
  stderr += c.toString("utf8");
  for (const l of c.toString("utf8").split("\n")) if (l.includes("ERROR") || l.includes("WARN")) console.log("      [err] " + l.slice(0, 200));
});

child.on("exit", () => {
  const parsed = events.map((e) => {
    try { return { tMs: e.tMs, ...JSON.parse(e.line) }; } catch { return { tMs: e.tMs, raw: e.line }; }
  });
  const byType = {};
  for (const p of parsed) byType[p.type] = (byType[p.type] || 0) + 1;
  const summary = {
    label,
    extra,
    totalMs: Date.now() - t0,
    firstStdoutEventMs: parsed[0]?.tMs ?? null,
    threadStartedMs: parsed.find((p) => p.type === "thread.started")?.tMs ?? null,
    turnStartedMs: parsed.find((p) => p.type === "turn.started")?.tMs ?? null,
    firstItemMs: parsed.find((p) => p.type?.startsWith("item."))?.tMs ?? null,
    turnCompletedMs: parsed.find((p) => p.type === "turn.completed")?.tMs ?? null,
    eventTypes: byType,
    events: parsed,
    stderrLines: stderr.split("\n").filter(Boolean).slice(0, 20),
  };
  writeFileSync(path.join(LOGS, `exec-timed-${label}.json`), JSON.stringify(summary, null, 1));
  console.log("\n--- SUMMARY " + label + " ---");
  console.log(JSON.stringify({ ...summary, events: undefined, stderrLines: undefined }, null, 1));
});
