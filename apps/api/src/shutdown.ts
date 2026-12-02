// What: closeOnSignals(app, {after}): on SIGTERM or SIGINT, close the Fastify app (its onClose hooks run: the audit
// summaries' final flush, the name backfill's timer), then `after` (close the database, give back a PGlite lock), then
// exit 0. A second signal while closing does nothing. Used by server.ts (Postgres, production) and dev-server.ts (PGlite).
// Why: PHASE2-SPEC A5b writes every open ten-minute summary window at app close, but server.ts never closed the app on
// a stop, so a container stop or redeploy dropped up to eleven minutes of agent.read / denied / rate_limited /
// auth.failed counts with no log line (repair finding, 2026-12-02). dev-server.ts had its own copy of this.
// How to tell it works: shutdown.test.ts (a fake process object: the open window is in audit_log before `after` runs,
// and exit is called once with 0).
// What makes it stale: a new entry point that doesn't call it, a stop that sends SIGKILL with no SIGTERM first (nothing
// can flush then), or a shutdown that must wait on something app.close() doesn't cover.
export interface ShutdownOptions {
  /** Runs once the app has closed (close the database; release a lock). Errors are logged, not thrown. */
  after?: () => unknown;
  /** The process to listen on (tests pass a fake). */
  proc?: Pick<NodeJS.Process, "on">;
  /** Default process.exit. */
  exit?: (code: number) => void;
}

interface Closable {
  close: () => PromiseLike<unknown>;
  log: { info: (o: object, m: string) => void; error: (o: object, m: string) => void };
}

export function closeOnSignals(app: Closable, opts: ShutdownOptions = {}): void {
  const proc = opts.proc ?? process;
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, "shutting down");
    try {
      await app.close();
    } catch (err) {
      app.log.error({ err }, "app close failed");
    }
    try {
      await opts.after?.();
    } catch (err) {
      app.log.error({ err }, "closing the database failed");
    }
    exit(0);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) proc.on(signal, () => void shutdown(signal));
}
