// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
#!/usr/bin/env node
// Probe #5: deep app-server session.
//  initialize -> model/list -> getAuthStatus -> account/rateLimits/read -> account/usage/read
//  -> account/read -> thread/start(baseInstructions override) -> turn 1 -> turn 2 (same thread)
//  -> thread/read (verify server-side history) -> turn/start with outputSchema
// Answers: multi-turn statefulness, warm-path latency, quota surfaces, instruction override.
import { CodexAppServer } from "./lib/appserver.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const LOGS = path.join(ROOT, "logs");
const SCRATCH = path.join(ROOT, "scratch");
mkdirSync(LOGS, { recursive: true });

const label = process.argv[2] || "deep";
const logPath = path.join(LOGS, `appserver-${label}.ndjson`);
const tSpawn = Date.now();
const s = new CodexAppServer({ cwd: SCRATCH, logPath, name: "dsh-probe" });
const out = { label, ts: new Date().toISOString(), rpc: {}, turns: [], notes: [] };

const waitFor = async (pred, ms = 180000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const hit = s.notifications.find(pred);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 15));
  }
  return null;
};

const summarizeTurn = (turnIdx, rpcMs, completed) => {
  const n = s.notifications.filter((x) => x.params?.turnId === completed?.params?.turn?.id || x.method === "turn/completed" || x.method === "turn/started");
  const all = s.notifications;
  const deltas = all.filter((x) => x.method === "item/agentMessage/delta");
  const reasoning = all.filter((x) => x.method === "item/reasoning/textDelta");
  const reasoningSummary = all.filter((x) => x.method === "item/reasoning/summaryTextDelta");
  const items = all.filter((x) => x.method === "item/completed").map((x) => ({ type: x.params.item.type, id: x.params.item.id, t: x.__tMs }));
  const usage = all.filter((x) => x.method === "thread/tokenUsage/updated").at(-1)?.params ?? null;
  return {
    turn: turnIdx,
    rpcRoundTripMs: rpcMs,
    firstNotificationMs: all[0]?.__tMs ?? null,
    firstItemStartedMs: all.find((x) => x.method === "item/started")?.__tMs ?? null,
    firstAgentDeltaMs: deltas[0]?.__tMs ?? null,
    completedMs: completed?.__tMs ?? null,
    deltaCount: deltas.length,
    assistantText: deltas.map((d) => d.params.delta).join(""),
    finalText: completed?.params?.turn?.items?.find((i) => i.type === "agentMessage")?.text ?? null,
    reasoningDeltaCount: reasoning.length,
    reasoningSummaryDeltaCount: reasoningSummary.length,
    items,
    usage: usage?.tokenUsage ?? null,
    turnStatus: completed?.params?.turn?.status ?? null,
    turnDurationMs: completed?.params?.turn?.durationMs ?? null,
    methodCounts: all.reduce((a, x) => ((a[x.method] = (a[x.method] || 0) + 1), a), {}),
  };
};

try {
  const tInit = Date.now();
  out.rpc.initialize = {
    wallMs: Date.now() - tInit,
    ...(await s.request("initialize", {
      clientInfo: { name: "dsh-probe", title: "DSH Probe", version: "0.0.1" },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        optOutNotificationMethods: ["remoteControl/status/changed", "mcpServer/startupStatus/updated", "app/list/updated", "fs/changed"],
      },
    })),
  };
  out.notes.push(`cold start: spawn -> initialize result = ${Date.now() - tSpawn} ms`);

  // --- account / quota surfaces ---
  try { out.rpc.getAuthStatus = await s.request("getAuthStatus", { includeToken: false, refreshToken: false }); }
  catch (e) { out.rpc.getAuthStatusError = String(e.message).slice(0, 300); }
  try { out.rpc.accountRead = await s.request("account/read", {}); }
  catch (e) { out.rpc.accountReadError = String(e.message).slice(0, 300); }
  try { out.rpc.rateLimits = await s.request("account/rateLimits/read", { excludeResetCreditDetails: false }); }
  catch (e) { out.rpc.rateLimitsError = String(e.message).slice(0, 300); }
  try { out.rpc.usage = await s.request("account/usage/read", {}); }
  catch (e) { out.rpc.usageError = String(e.message).slice(0, 300); }

  const tModels = Date.now();
  const models = await s.request("model/list", { limit: 50 });
  out.rpc.modelList = { wallMs: Date.now() - tModels, count: models.data.length, nextCursor: models.nextCursor, models: models.data.map((m) => ({ id: m.id, displayName: m.displayName, isDefault: m.isDefault, hidden: m.hidden, defaultReasoningEffort: m.defaultReasoningEffort, efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort), modalities: m.inputModalities, serviceTiers: m.serviceTiers.map((t) => t.id), multiAgentVersion: m.multiAgentVersion })) };

  // --- thread/start with instruction override ---
  const tThread = Date.now();
  const ts = await s.request("thread/start", {
    cwd: SCRATCH,
    model: "gpt-6.3-astra",
    approvalPolicy: "never",
    sandbox: "read-only",
    ephemeral: true,
    baseInstructions: "You are a bare chat completion endpoint. Answer the user's message directly in plain text. Never call tools. Never describe plans.",
    developerInstructions: null,
    config: { model_reasoning_effort: "low" },
  });
  out.rpc.threadStart = { wallMs: Date.now() - tThread, ...ts, thread: { ...ts.thread, turns: `(${ts.thread.turns.length} turns)` } };
  const threadId = ts.thread.id;

  // --- turn 1 (cold-ish) ---
  s.resetClock();
  let t = Date.now();
  const r1 = await s.request("turn/start", { threadId, input: [{ type: "text", text: "reply with exactly: PONG", text_elements: [] }] });
  let c1 = await waitFor((x) => x.method === "turn/completed");
  out.turns.push(summarizeTurn(1, Date.now() - t, { ...c1, params: c1?.params }));

  // --- turn 2 (warm, same thread, no history resent) ---
  s.resetClock();
  t = Date.now();
  const r2 = await s.request("turn/start", { threadId, input: [{ type: "text", text: "What word did I ask you to reply with? Answer with one word.", text_elements: [] }] });
  const c2 = await waitFor((x) => x.method === "turn/completed");
  out.turns.push(summarizeTurn(2, Date.now() - t, c2));

  // --- thread/read: is history server-side? ---
  try {
    const tr = await s.request("thread/read", { threadId, includeTurns: true });
    out.rpc.threadRead = {
      threadId: tr.thread.id,
      turnCount: tr.thread.turns.length,
      itemsPerTurn: tr.thread.turns.map((x) => x.items.map((i) => i.type)),
      lastTurnStatus: tr.thread.turns.at(-1)?.status,
    };
  } catch (e) { out.rpc.threadReadError = String(e.message).slice(0, 400); }

  // --- turn 3: JSON-schema constrained answer ---
  s.resetClock();
  t = Date.now();
  const r3 = await s.request("turn/start", {
    threadId,
    input: [{ type: "text", text: "Return the word PONG as JSON.", text_elements: [] }],
    outputSchema: { type: "object", properties: { word: { type: "string" } }, required: ["word"], additionalProperties: false },
  });
  const c3 = await waitFor((x) => x.method === "turn/completed");
  out.turns.push(summarizeTurn(3, Date.now() - t, c3));

  out.threadId = threadId;
  out.approvalRequests = s.inbox.map((r) => r.method);
  out.stderrHead = s.stderr.slice(0, 800);
} catch (e) {
  out.error = String(e.message).slice(0, 2000);
  out.stderrHead = s.stderr.slice(0, 2000);
} finally {
  s.close();
}

writeFileSync(path.join(LOGS, `deep-${label}.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1).slice(0, 12000));
