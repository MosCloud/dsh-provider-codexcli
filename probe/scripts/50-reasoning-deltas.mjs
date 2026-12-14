// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
#!/usr/bin/env node
// Probe #6: capture reasoning-delta notification shapes (effort=medium, summary=auto)
// plus the exact notification vocabulary of one turn, verbatim.
import { CodexAppServer } from "./lib/appserver.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const LOGS = path.join(ROOT, "logs");
const SCRATCH = path.join(ROOT, "scratch");
mkdirSync(LOGS, { recursive: true });

const s = new CodexAppServer({ cwd: SCRATCH, logPath: path.join(LOGS, "appserver-reasoning.ndjson"), name: "dsh-probe" });
const out = { raw: [] };
const waitFor = async (pred, ms = 240000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const hit = s.notifications.find(pred);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 20));
  }
  return null;
};

try {
  await s.request("initialize", {
    clientInfo: { name: "dsh-probe", title: "DSH Probe", version: "0.0.1" },
    capabilities: { experimentalApi: true, requestAttestation: false, optOutNotificationMethods: ["remoteControl/status/changed"] },
  });
  const t0 = Date.now();
  const ts = await s.request("thread/start", {
    cwd: SCRATCH,
    approvalPolicy: "never",
    sandbox: "read-only",
    ephemeral: true,
    baseInstructions: "You are a bare chat endpoint. Answer directly.",
    config: { model_reasoning_effort: "low", ...JSON.parse(process.env.PROBE_THREAD_CONFIG || "{}") },
  });
  out.threadStartMs = Date.now() - t0;
  s.resetClock();
  const t = Date.now();
  await s.request("turn/start", {
    threadId: ts.thread.id,
    input: [{ type: "text", text: "In exactly one sentence, explain why the sky looks blue.", text_elements: [] }],
    effort: process.env.PROBE_EFFORT || "medium",
    summary: process.env.PROBE_SUMMARY || "auto",
  });
  const done = await waitFor((x) => x.method === "turn/completed");
  out.totalMs = Date.now() - t;
  out.completed = done?.params?.turn?.status;
  out.methods = [...new Set(s.notifications.map((n) => n.method))];
  // verbatim samples of every distinct method (payload trimmed to 1200 chars)
  const seen = new Set();
  for (const n of s.notifications) {
    if (seen.has(n.method)) continue;
    seen.add(n.method);
    out.raw.push({ tMs: +n.__tMs.toFixed(1), method: n.method, params: JSON.parse(JSON.stringify(n.params).slice(0, 1200)) });
  }
  out.text = s.notifications.filter((n) => n.method === "item/agentMessage/delta").map((n) => n.params.delta).join("");
  out.reasoningText = s.notifications.filter((n) => n.method === "item/reasoning/textDelta").map((n) => n.params.delta).join("").slice(0, 400);
  out.reasoningSummary = s.notifications.filter((n) => n.method === "item/reasoning/summaryTextDelta").map((n) => n.params.delta).join("").slice(0, 400);
  out.usage = s.notifications.filter((n) => n.method === "thread/tokenUsage/updated").at(-1)?.params?.tokenUsage ?? null;
} catch (e) {
  out.error = String(e.message).slice(0, 1500);
} finally {
  s.close();
}
writeFileSync(path.join(LOGS, "reasoning-turn.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ ...out, raw: out.raw?.map((r) => r.method) }, null, 1).slice(0, 3000));
