// snapshot at the time of investigation; the decision it produced is recorded in
// docs/FIX-LOG.md. May reference paths or signatures that no longer exist — read it as
// evidence, not as a test.
#!/usr/bin/env node
// Probe #1: determine app-server stdio wire framing.
// Sends one newline-delimited JSON-RPC 2.0 `initialize` request without Content-Length
// headers, then dumps raw stdout bytes to decide LSP-style vs NDJSON.
import { spawn } from "node:child_process";

const raw = [];
const child = spawn("codex", ["app-server", "--listen", "stdio://"], {
  stdio: ["pipe", "pipe", "pipe"],
});
child.stdout.on("data", (b) => raw.push(b));
child.stderr.on("data", (b) => raw.push(Buffer.concat([Buffer.from("\n[STDERR] "), b])));

const req = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    clientInfo: { name: "dsh-probe", title: "DSH Probe", version: "0.0.1" },
    capabilities: { experimentalApi: true, requestAttestation: false },
  },
};
child.stdin.write(JSON.stringify(req) + "\n");

setTimeout(() => {
  const buf = Buffer.concat(raw);
  console.log("=== RAW BYTES (first 900) ===");
  console.log(JSON.stringify(buf.toString("utf8").slice(0, 900)));
  console.log("=== HEX HEAD (first 160 bytes) ===");
  console.log(buf.subarray(0, 160).toString("hex").replace(/(.{32})/g, "$1\n"));
  console.log("=== starts with Content-Length? ===", /^Content-Length:/i.test(buf.toString("utf8")));
  child.kill("SIGKILL");
  process.exit(0);
}, 4000);
