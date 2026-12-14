// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
#!/usr/bin/env node
// Probe #3: what actually shrinks `codex debug prompt-input` (i.e. what wrapper text
// can be removed from a request). Runs several config variants and reports item sizes.
import { execFile } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const LOGS = path.join(ROOT, "logs");
mkdirSync(LOGS, { recursive: true });

const COMMON_TAME = [
  "-c", 'include_permissions_instructions=false',
  "-c", 'include_apps_instructions=false',
  "-c", 'include_collaboration_mode_instructions=false',
  "-c", 'include_environment_context=false',
];

const VARIANTS = {
  "baseline": [],
  "instr-only": ["-c", 'instructions="You are a plain chat model. Answer the user."'],
  "instr+noinc":
    ["-c", 'instructions="You are a plain chat model. Answer the user."', ...COMMON_TAME],
  "instr+noinc+noagentsmd":
    ["-c", 'instructions="You are a plain chat model. Answer the user."', ...COMMON_TAME,
     "-c", "project_doc_max_bytes=0"],
  "instr+noinc+nomcp":
    ["-c", 'instructions="You are a plain chat model. Answer the user."', ...COMMON_TAME,
     "-c", "mcp_servers={}"],
  "instr+noinc+noplugins+nomcp":
    ["-c", 'instructions="You are a plain chat model. Answer the user."', ...COMMON_TAME,
     "-c", "mcp_servers={}", "-c", "features.plugins=false", "-c", "features.multi_agent=false"],
  "everything-off":
    ["-c", 'instructions="You are a plain chat model. Answer the user."', ...COMMON_TAME,
     "-c", "mcp_servers={}", "-c", "features.plugins=false", "-c", "features.multi_agent=false",
     "-c", "features.memories=false", "-c", "features.skills=false", "-c", "features.goals=false",
     "-c", "features.hooks=false", "-c", "project_doc_max_bytes=0"],
};

function run(variant, args) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    execFile(
      "codex",
      ["debug", "prompt-input", "reply with exactly: PONG", ...args],
      { cwd: path.join(ROOT, "scratch"), timeout: 180000, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const rec = { variant, args, wallMs: Date.now() - t0, ok: !err, stderr: (stderr || "").slice(0, 600) };
        try {
          const j = JSON.parse(stdout);
          rec.totalItems = j.length;
          rec.totalChars = JSON.stringify(j).length;
          rec.items = j.map((it) => ({
            type: it.type,
            role: it.role,
            chars: JSON.stringify(it).length,
            head: (it.content?.[0]?.text ?? "").slice(0, 100).replace(/\n/g, "\\n"),
            toolCount: it.tools ? JSON.stringify(it.tools).match(/"type":"function"/g)?.length ?? null : null,
          }));
          writeFileSync(path.join(LOGS, `prompt-variant-${variant}.json`), JSON.stringify(j, null, 1));
        } catch {
          rec.parseError = (stdout || "").slice(0, 300);
        }
        resolve(rec);
      },
    );
  });
}

const results = [];
// sequential: avoids concurrent model-catalog refresh storms
for (const [variant, args] of Object.entries(VARIANTS)) {
  const r = await run(variant, args);
  results.push(r);
  console.log(
    variant.padEnd(30),
    `wall=${String(r.wallMs).padStart(6)}ms`,
    "items=" + r.totalItems,
    "chars=" + r.totalChars,
    "| " + (r.items || []).map((i) => `${i.type}:${i.chars}`).join(" "),
  );
}
writeFileSync(path.join(LOGS, "prompt-variants.json"), JSON.stringify(results, null, 1));
