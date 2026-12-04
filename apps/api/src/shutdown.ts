// What: closeOnSignals(app, {after}): on SIGTERM or SIGINT, close the Fastify app (its onClose hooks run: the audit
// summaries' final flush, the name backfill's timer), then `after` (close the database, give back a PGlite lock), then
// exit. A second signal while closing does nothing. Used by server.ts (Postgres, production) and dev-server.ts (PGlite).
// Why: PHASE2-SPEC A5b writes every open ten-minute summary window at app close, but server.ts never closed the app on
// a stop, so a container stop or redeploy dropped up to eleven minutes of agent.read / denied / rate_limited /
// auth.failed counts with no log line (repair finding, 2026-12-02). dev-server.ts had its own copy of this.
// Outside review 2026-12-02, M22 (2026-12-04): the exit code is 1 when the app's close or `after` failed (it was always
// 0); an unhandled rejection or an uncaught exception is logged and closes the app the same way, exit 1 (there were no
// handlers: Node printed and died with nothing flushed); and a close that hangs is ended at `forceAfterMs` (default 20 s,
// under the compose file's stop_grace_period of 25 s, so Docker's SIGKILL never comes first) with exit 1.
// How to tell it works: shutdown.test.ts (a fake process object: the open window is in audit_log before `after` runs,
// exit is called once with 0; 1 after a failed close, a failed `after`, a crash, or a hang).
// What makes it stale: a new entry point that doesn't call it, a stop that sends SIGKILL with no SIGTERM first (nothing
// can flush then), or a shutdown that must wait on something app.close() doesn't cover.
export interface ShutdownOptions {
  /** Runs once the app has closed (close the database; release a lock). Errors are logged, and make the exit code 1. */
  after?: () => unknown;
  /** The process to listen on (tests pass a fake). */
  proc?: Pick<NodeJS.Process, "on">;
  /** Default process.exit. */
  exit?: (code: number) => void;
  /** M22: past this, a close still running is abandoned and the process exits 1. Default FORCE_EXIT_MS. */
  forceAfterMs?: number;
}

/** M22: under docker-compose.prod.yml's stop_grace_period (25 s) for the api, so a hung close exits before SIGKILL. */
export const FORCE_EXIT_MS = 20_000;

interface Closable {
  close: () => PromiseLike<unknown>;
  log: { info: (o: object, m: string) => void; error: (o: object, m: string) => void; fatal?: (o: object, m: string) => void };
}

export function closeOnSignals(app: Closable, opts: ShutdownOptions = {}): void {
  const proc = opts.proc ?? process;
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const forceAfterMs = opts.forceAfterMs ?? FORCE_EXIT_MS;
  let closing = false;
  let crashed = false;
  let exited = false;
  const exitOnce = (code: number) => {
    if (exited) return;
    exited = true;
    exit(code);
  };
  const shutdown = async (why: string, code: number) => {
    if (closing) return;
    closing = true;
    app.log.info({ why }, "shutting down");
    const force = setTimeout(() => {
      app.log.error({ forceAfterMs }, "shutdown took too long; exiting");
      exitOnce(1);
    }, forceAfterMs);
    force.unref?.();
    try {
      await app.close();
    } catch (err) {
      app.log.error({ err }, "app close failed");
      code = 1;
    }
    try {
      await opts.after?.();
    } catch (err) {
      app.log.error({ err }, "closing the database failed");
      code = 1;
    }
    clearTimeout(force);
    exitOnce(crashed ? 1 : code);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) proc.on(signal, () => void shutdown(signal, 0));
  // M22: a crash is closed like a stop (the summaries flushed, the database closed), and exits 1.
  const crash = (kind: string) => (err: unknown) => {
    crashed = true; // a crash during a stop's close still exits 1
    (app.log.fatal ?? app.log.error).call(app.log, { err }, kind);
    void shutdown(kind, 1);
  };
  proc.on("unhandledRejection", crash("unhandledRejection"));
  proc.on("uncaughtException", crash("uncaughtException"));
}
