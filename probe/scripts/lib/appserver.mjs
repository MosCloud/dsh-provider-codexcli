// Minimal NDJSON JSON-RPC 2.0 client for `codex app-server --listen stdio://`.
// Framing facts (verified empirically, see logs/00-framing.log):
//   * requests/responses/notifications are single-line JSON, "\n"-terminated
//   * NO `Content-Length:` / LSP-style headers
//   * outgoing requests carry "jsonrpc":"2.0"
//   * incoming responses are {id, result} or {id, error} — no "jsonrpc" member
//   * incoming notifications are {method, params, emittedAtMs?}
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";

export class CodexAppServer {
  constructor({ cwd, args = [], logPath = null, env = process.env, name = "dsh-probe" } = {}) {
    this.cwd = cwd;
    this.nextId = 1;
    this.pending = new Map();
    this.notifications = [];
    this.inbox = []; // server->client requests (approvals)
    this.t0 = 0;
    this.child = spawn("codex", ["app-server", "--listen", "stdio://", ...args], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.log = logPath ? createWriteStream(logPath) : null;
    this.stderr = "";
    let buf = "";
    this.child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        this._onLine(line);
      }
    });
    this.child.stderr.on("data", (c) => {
      this.stderr += c.toString("utf8");
    });
    this.child.on("exit", (code, sig) => {
      for (const p of this.pending.values()) p.reject(new Error(`app-server exited code=${code} sig=${sig}\n${this.stderr}`));
      this.pending.clear();
    });
  }

  _stamp() {
    return this.t0 ? Number(process.hrtime.bigint() - this.t0) / 1e6 : 0;
  }

  _onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      console.error("[non-json line]", line.slice(0, 200));
      return;
    }
    msg.__tMs = this._stamp();
    if (this.log) this.log.write(JSON.stringify({ t: msg.__tMs, ...msg }) + "\n");
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
      const p = this.pending.get(msg.id);
      if (p) {
        this.pending.delete(msg.id);
        msg.error ? p.reject(Object.assign(new Error(JSON.stringify(msg.error)), { rpcError: msg.error })) : p.resolve(msg.result);
      }
      return;
    }
    if (msg.id !== undefined && msg.method) {
      // server -> client request (approval etc.)
      this.inbox.push(msg);
      // Auto-answer approvals so a probe turn can never hang.
      if (/requestApproval|requestUserInput/.test(msg.method)) {
        this.write({ id: msg.id, result: { decision: "decline" } });
      }
      return;
    }
    if (msg.method) this.notifications.push(msg);
  }

  write(obj) {
    this.child.stdin.write(JSON.stringify(obj) + "\n");
  }

  request(method, params, timeoutMs = 120000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  resetClock() {
    this.t0 = process.hrtime.bigint();
    this.notifications.length = 0;
  }

  close() {
    try { this.child.stdin.end(); } catch {}
    try { this.child.kill("SIGKILL"); } catch {}
    if (this.log) this.log.end();
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
