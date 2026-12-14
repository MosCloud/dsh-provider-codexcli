// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
#!/usr/bin/env node
// Probe #2: full app-server round trip over stdio NDJSON.
// initialize -> model/list -> thread/start -> turn/start("reply with exactly: PONG")
// Captures every notification with relative ms timings.
import { CodexAppServer } from "./lib/appserver.mjs";
import { mkdirSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const LOGS = path.join(ROOT, "logs");
const SCRATCH = path.join(ROOT, "scratch");
mkdirSync(LOGS, { recursive: true });
mkdirSync(SCRATCH, { recursive: true });

const PROMPT = process.argv[2] || "reply with exactly: PONG";
const variant = process.argv[3] || "baseline";
const logPath = path.join(LOGS, `appserver-${variant}.ndjson`);

const cwd = process.env.PROBE_CWD || SCRATCH;
// Any extra argv tokens are passed straight through to `codex app-server`,
// e.g. -c instructions="..." -c project_doc_max_bytes=0
const extraArgs = process.argv.slice(4);
const tSpawn = Date.now();
const s = new CodexAppServer({ cwd, args: extraArgs, logPath, name: "dsh-probe" });

const out = { variant, cwd, appServerArgs: extraArgs, prompt: PROMPT, ts: new Date().toISOString(), steps: {} };
const methCounts = {};

function note() {
  for (const n of s.notifications) methCounts[n.method] = (methCounts[n.method] || 0) + 1;
}

try {
  s.resetClock();
  const tInit = Date.now();
  const init = await s.request("initialize", {
    clientInfo: { name: "dsh-probe", title: "DSH Probe", version: "0.0.1" },
    capabilities: {
      experimentalApi: true,
      requestAttestation: false,
      optOutNotificationMethods: [
        "remoteControl/status/changed",
        "mcpServer/startupStatus/updated",
        "account/updated",
        "app/list/updated",
        "skills/changed",
        "fs/changed",
        "thread/readState/changed",
      ],
    },
  });
  out.steps.initialize = { wallMs: Date.now() - tInit, result: init };

  const models = await s.request("model/list", { limit: 50, includeHidden: false });
  out.steps.modelList = {
    count: models.data.length,
    nextCursor: models.nextCursor,
    ids: models.data.map((m) => m.id),
  };

  const ts = await s.request("thread/start", {
    cwd,
    model: process.env.PROBE_MODEL || null,
    approvalPolicy: "never",
    sandbox: "read-only",
    ephemeral: true,
  });
  out.steps.threadStart = {
    threadId: ts.thread.id,
    sessionId: ts.thread.sessionId,
    model: ts.thread.model,
    modelProvider: ts.thread.modelProvider,
    source: ts.thread.source,
    cliVersion: ts.thread.cliVersion,
    cwd: ts.thread.cwd,
    status: ts.thread.status,
    path: ts.thread.path,
    // whatever else the server hands back
    extraKeys: Object.keys(ts).filter((k) => k !== "thread"),
    threadKeys: Object.keys(ts.thread),
  };
  out.threadId = ts.thread.id;

  // ---- the interesting part: timed turn ----
  s.resetClock();
  const tTurn = Date.now();
  const turn = await s.request(
    "turn/start",
    { threadId: ts.thread.id, input: [{ type: "text", text: PROMPT, text_elements: [] }] },
    300000,
  );
  out.steps.turnStartRpc = { roundTripMs: Date.now() - tTurn, turnId: turn.turn?.id, status: turn.turn?.status };

  // wait for turn/completed
  const deadline = Date.now() + 300000;
  let completed = null;
  while (Date.now() < deadline) {
    completed = s.notifications.find((n) => n.method === "turn/completed");
    if (completed) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  out.steps.turnCompleted = !!completed;

  const n = s.notifications;
  const deltas = n.filter((x) => x.method === "item/agentMessage/delta");
  const firstDelta = deltas[0];
  const firstAny = n[0];
  out.timings = {
    spawnToInitResultMs: Date.now() - tSpawn,
    turnSendToFirstNotificationMs: firstAny?.__tMs ?? null,
    turnSendToFirstAgentDeltaMs: firstDelta?.__tMs ?? null,
    turnSendToTurnCompletedMs: completed?.__tMs ?? null,
    deltaCount: deltas.length,
    assistantText: deltas.map((d) => d.params.delta).join(""),
  };

  note();
  out.notificationSequence = n.map((x) => ({ t: x.__tMs, m: x.method }));
  out.notificationCounts = methCounts;
  out.usage = n.filter((x) => x.method === "thread/tokenUsage/updated").at(-1)?.params ?? null;
  out.turnCompletedPayload = completed?.params ?? null;
  out.agentMessageItems = n
    .filter((x) => x.method === "item/completed" && x.params.item.type === "agentMessage")
    .map((x) => x.params.item);
  out.reasoningDeltas = n
    .filter((x) => /reasoning/.test(x.method))
    .slice(0, 3)
    .map((x) => ({ m: x.method, p: x.params.delta?.slice(0, 120) ?? x.params }));
  out.approvalRequests = s.inbox.map((r) => ({ method: r.method, params: r.params }));
  out.stderrHead = s.stderr.slice(0, 1200);
} catch (e) {
  out.error = String(e?.message || e);
  out.stderrHead = s.stderr.slice(0, 3000);
} finally {
  s.close();
}

console.log(JSON.stringify(out, null, 2));
