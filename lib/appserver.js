/**
 * One long-lived `codex app-server` child process plus the JSON-RPC wiring over
 * its stdio.
 *
 * Framing and request correlation belong to `JsonRpcLineTransport`
 * (`@deepseek-ai/dsh-sdk-protocol`); this module owns only the product surface:
 * the taming flags, the reverse-request policy, the stderr ring buffer, and
 * orderly shutdown.
 *
 * @module dsh-provider-codexcli/appserver
 */
import { spawn } from 'node:child_process';
import { JsonRpcLineTransport, JsonRpcResponseError } from '@deepseek-ai/dsh-sdk-protocol';
import { LlmError } from '@deepseek-ai/dsh-llm';
/**
 * Flags that shrink codex's own prompt to the smallest honest surface.
 *
 * `project_doc_max_bytes=0` is load-bearing: without it a repository
 * `AGENTS.md` joins the prompt right behind the folded system prompt and can
 * raise the per-thread input floor from ~9.5k to 17k+ tokens.
 */
const TAMING_FLAGS = [
    'app-server',
    '--listen',
    'stdio://',
    '--disable', 'plugins',
    '--disable', 'hooks',
    '--disable', 'apps',
    '--disable', 'memories',
    '--disable', 'browser_use',
    '--disable', 'computer_use',
    '-c', 'notify=[]',
    '-c', 'include_permissions_instructions=false',
    '-c', 'include_apps_instructions=false',
    '-c', 'include_collaboration_mode_instructions=false',
    '-c', 'include_environment_context=false',
    '-c', 'project_doc_max_bytes=0',
];
/** Reverse requests answered without consulting the harness. */
const DECLINE = Object.freeze({
    'item/commandExecution/requestApproval': { decision: 'decline' },
    'item/fileChange/requestApproval': { decision: 'decline' },
    'item/permissions/requestApproval': { decision: 'decline' },
    'applyPatchApproval': { decision: 'decline' },
    'execCommandApproval': { decision: 'decline' },
    'mcpServer/elicitation/request': { action: 'decline' },
    'attestation/generate': {},
});
/** One live app-server child. */
/**
 * Reject after a deadline, naming the call.
 *
 * Shared by the request path and the handshake so both report the same way.
 * @param method - named in the failure.
 * @param ms - how long the call may take.
 */
function expire(method, ms) {
    let timer;
    const promise = new Promise((_, reject) => {
        timer = setTimeout(() => {
            const limit = ms >= 1_000 ? `${Math.round(ms / 1_000)}s` : `${ms}ms`;
            reject(new LlmError(`codex-cli: ${method} did not answer within ${limit}`, 'TIMEOUT'));
        }, ms);
    });
    // The caller clears it when the race settles: an expired deadline must not keep the
    // event loop alive, and it must not fire into a settled race either.
    return { promise, cancel: () => { if (timer !== undefined)
            clearTimeout(timer); } };
}
/**
 * Turn an OS spawn failure into a failure the reader can act on.
 *
 * A mistyped path is permanent: reporting it as `TRANSPORT` would let the retry policy
 * spawn it five more times for nothing, and the message would be Node's rather than the
 * value the reader typed. Anything else (no file handles, no memory) may pass.
 * @param bin - the configured executable.
 * @param error - the `error` event's argument.
 */
function startFailure(bin, error) {
    const reason = error.code ?? error.message;
    const permanent = reason === 'ENOENT' || reason === 'EACCES';
    return new LlmError(`codex-cli: cannot start "${bin}": ${reason}`, permanent ? 'INVALID_CONFIG' : 'TRANSPORT');
}
export class CodexAppServer {
    options;
    child;
    /** False once the child has exited, so a caller can notice instead of reusing it. */
    alive = false;
    transport;
    stderrTail = [];
    disposed = false;
    handlers = new Set();
    peerVersion;
    terminated = false;
    terminatedWaiters = new Set();
    constructor(options) {
        this.options = options;
    }
    /** The `userAgent` the server reported at `initialize`, when it got that far. */
    get userAgent() {
        return this.peerVersion;
    }
    /** Last lines of child stderr, for diagnostics. */
    get stderr() {
        return this.stderrTail;
    }
    /** Spawn the child and complete the handshake. */
    async start() {
        if (this.child !== undefined)
            return;
        const child = spawn(this.options.bin, [...TAMING_FLAGS], {
            cwd: this.options.cwd,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: process.env,
        });
        this.child = child;
        if (child.stdout === null || child.stdin === null) {
            throw new Error('codex app-server: stdio unavailable');
        }
        // A missing or unexecutable binary is reported as an `error` event on the child,
        // and an unhandled one takes the whole process down — a typo in `codexBin` would
        // crash DSH instead of failing the request. Keep the reason and let start() fail.
        const spawnFailure = new Promise((_, reject) => {
            child.on('error', (error) => { reject(startFailure(this.options.bin, error)); });
        });
        spawnFailure.catch(() => { });
        // Writing to a child that has already died raises EPIPE on its stdin, and nothing
        // below listens for it: an unhandled stream error would take the host down. Close
        // the transport instead, which ends the turn with the reason.
        child.stdin.on('error', () => {
            this.alive = false;
            this.announceClosure('the app-server stopped accepting input');
            this.transport?.close();
        });
        child.stderr?.setEncoding('utf8');
        child.stderr?.on('data', (chunk) => {
            for (const line of chunk.split('\n')) {
                if (line.length === 0)
                    continue;
                this.stderrTail.push(line);
                if (this.stderrTail.length > 200)
                    this.stderrTail.shift();
            }
        });
        child.on('exit', () => {
            this.alive = false;
            this.markTerminated();
            // A dead child must not leave callers waiting on unanswerable requests: the
            // close below ends every in-flight turn instead of letting it idle out.
            this.announceClosure('the app-server exited');
            this.transport?.close();
        });
        const transport = new JsonRpcLineTransport(child.stdout, child.stdin);
        this.transport = transport;
        transport.onNotification((method, params) => {
            for (const handler of this.handlers) {
                handler(method, (params ?? {}));
            }
        });
        transport.onRequest(async (method) => {
            const fixed = DECLINE[method];
            if (fixed !== undefined)
                return fixed;
            // Never leave a reverse request unanswered: an unhandled one blocks the
            // turn forever with no timeout on the server side.
            this.options.logger.warn(`codex-cli: declining unsupported reverse request ${method}`);
            return { errorMessage: `unsupported by dsh-provider-codexcli: ${method}`, success: false };
        });
        transport.start();
        const initialize = transport.request('initialize', {
            clientInfo: {
                // Both fields are load-bearing for outbound shaping: the user agent
                // carries `(name; version)`, so an omitted version is visibly not a
                // stock CLI.
                name: 'codex_exec',
                title: 'codex',
                version: this.options.clientVersion,
            },
            capabilities: {
                experimentalApi: true,
                // Without this the server may send `attestation/generate`, which we do
                // not implement; refusing it would hang the turn.
                requestAttestation: false,
            },
        });
        let result;
        try {
            // A handshake that never completes would hold every caller waiting on `starting`,
            // and a child that answers late would leave a second instance alive beside the one
            // `ensureServer` starts after the failure. Both are settled here.
            const handshakeDeadline = expire('initialize', 60_000);
            try {
                result = await Promise.race([spawnFailure, initialize, handshakeDeadline.promise]);
            }
            finally {
                handshakeDeadline.cancel();
            }
        }
        catch (error) {
            await this.stop().catch(() => { });
            throw error;
        }
        this.alive = true;
        const peer = result;
        if (typeof peer?.userAgent === 'string')
            this.peerVersion = peer.userAgent;
    }
    /** Subscribe to server notifications. */
    /** True while the child is running and able to answer. */
    get running() {
        const child = this.child;
        // `exitCode` and `signalCode` are checked too: the exit event sets `alive` false,
        // but that lands a moment after the process is gone, and a request in that window
        // would otherwise be handed a child that cannot answer.
        return this.alive && this.disposed !== true && child !== undefined
            && child.exitCode === null && child.signalCode === null;
    }
    /**
     * Tell every in-flight turn that the child is gone.
     *
     * Without this the subscribers are simply dropped, and a turn that was streaming
     * waits out its idle timeout — the full adapter idle budget for an event that
     * already happened a moment ago.
     * @param reason - shown to the reader as the failure's detail.
     */
    announceClosure(reason) {
        for (const handler of [...this.handlers]) {
            try {
                handler('transport/closed', { reason });
            }
            catch { /* a broken subscriber must not stop the others */ }
        }
    }
    onNotification(handler) {
        this.handlers.add(handler);
        return () => { this.handlers.delete(handler); };
    }
    markTerminated() {
        if (this.terminated)
            return;
        this.terminated = true;
        for (const notify of [...this.terminatedWaiters])
            notify();
    }
    /** True only once the child process has actually exited or stop completed. */
    get processTerminated() {
        if (this.terminated)
            return true;
        const child = this.child;
        return child !== undefined && (child.exitCode !== null || child.signalCode !== null);
    }
    /** Resolves once termination is positively confirmed; transport.close is not enough. */
    terminationWaiter() {
        let settled = false;
        let resolvePromise;
        const promise = new Promise((resolve) => { resolvePromise = resolve; });
        const finish = () => {
            if (settled)
                return;
            settled = true;
            resolvePromise();
        };
        const notify = () => {
            this.terminatedWaiters.delete(notify);
            finish();
        };
        if (this.processTerminated)
            finish();
        else
            this.terminatedWaiters.add(notify);
        return {
            promise,
            cancel: () => { this.terminatedWaiters.delete(notify); },
        };
    }
    waitForTermination() {
        return this.terminationWaiter().promise;
    }
    /**
     * Send a request without coupling its transport lifetime to a local deadline.
     * Callers that impose a budget retain the returned terminal promise so a late
     * server response (or confirmed child termination) remains observable.
     */
    requestDetached(method, params, signal) {
        const transport = this.transport;
        if (transport === undefined || this.disposed || !this.running)
            return { state: 'not_sent' };
        let raw;
        try {
            raw = transport.request(method, params, signal);
        }
        catch (error) {
            const termination = this.terminationWaiter();
            return {
                state: 'sent',
                terminal: Promise.resolve({ kind: 'transport_error', error }),
                serverTerminated: termination.promise,
            };
        }
        const termination = this.terminationWaiter();
        const terminal = raw.then((value) => ({ kind: 'response', value }), (error) => error instanceof JsonRpcResponseError
            ? { kind: 'server_error', error }
            : { kind: 'transport_error', error });
        // A definite response/server error no longer needs a child-exit watcher.
        // Transport failures (no terminal) keep it until termination is confirmed.
        void terminal.then((result) => {
            if (result.kind !== 'transport_error')
                termination.cancel();
        });
        return { state: 'sent', terminal, serverTerminated: termination.promise };
    }
    /** Send one request and await its result. */
    async request(method, params, signal, 
    /** How long this call may wait; every request is bounded, none is unbounded. */
    timeoutMs = 60_000) {
        const transport = this.transport;
        if (transport === undefined || this.disposed) {
            throw new Error('codex app-server: not running');
        }
        // The transport settles only on a response, an abort, or a broken pipe, so a child
        // that accepts a call and goes quiet would hold every caller forever — including the
        // `initialize` handshake that start() waits on. One policy, applied here once.
        const deadline = expire(method, timeoutMs);
        try {
            return await Promise.race([
                transport.request(method, params, signal),
                deadline.promise,
            ]);
        }
        finally {
            deadline.cancel();
        }
    }
    /**
     * Stop the child. The server writes rollout files while running, so the
     * shutdown escalates instead of signalling outright.
     */
    async stop() {
        if (this.disposed)
            return;
        this.disposed = true;
        this.alive = false;
        this.announceClosure('the app-server was stopped');
        this.handlers.clear();
        const child = this.child;
        this.child = undefined;
        this.transport?.close();
        this.transport = undefined;
        // `exitCode` stays null when the child died from a signal, so a killed process
        // would look alive here and `stop()` would wait for an exit event that already
        // happened — forever.
        if (child === undefined || child.exitCode !== null || child.signalCode !== null) {
            this.markTerminated();
            return;
        }
        const closed = new Promise((resolve) => { child.once('exit', () => { resolve(); }); });
        child.stdin?.end();
        const timer = setTimeout(() => { child.kill('SIGTERM'); }, 5_000);
        const killTimer = setTimeout(() => { child.kill('SIGKILL'); }, 10_000);
        await closed;
        this.markTerminated();
        clearTimeout(timer);
        clearTimeout(killTimer);
    }
}
/** Narrow a transport failure to the JSON-RPC code it carried, when it had one. */
export function rpcMessage(error) {
    if (error instanceof JsonRpcResponseError)
        return `${String(error.code)}: ${error.message}`;
    return error instanceof Error ? error.message : String(error);
}
