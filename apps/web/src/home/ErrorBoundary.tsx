// What: the app's error boundaries (outside review 2026-12-02, M24). `ErrorBoundary` catches a render error below it and
// draws the error page (home/ErrorPage.tsx, "Something got tangled", TRY AGAIN and GO HOME) in its place, or, as
// `variant="panel"`, a short note with TRY AGAIN inside the shell's centre, so the room list, the spine and the member
// panel stay up. main.tsx wraps the whole app in one; pages/HomePage.tsx wraps its centre in a panel one.
// Why: there was none anywhere, so any throw while rendering (a mention list that shrank under the pick, a date that
// isn't one, a stored sprite of the wrong shape) unmounted the whole React tree and left a blank page with no way on.
// How to tell it works: home/error-boundary.test.tsx (a throwing page under the real App, a throwing centre under the
// real HomePage, TRY AGAIN and a new address clearing it).
// What makes it stale: React gaining a hook form of error boundaries, the error page's words changing (the test reads
// them), or a page needing its own recovery (then it gets its own boundary closer to it).
import { Component, type ErrorInfo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ErrorPage } from "./ErrorPage";

/** The panel variant's sentence (the test reads it). */
export const PANEL_TANGLED = "Something got tangled showing this.";

interface Props {
  children: ReactNode;
  /** A new value clears a caught error (the address: moving elsewhere shows the new page, not the old error). */
  resetKey?: unknown;
  /** "page" (default): the whole error page. "panel": a note in the shell's centre, the rest of the shell kept. */
  variant?: "page" | "panel";
}

interface State {
  error?: Error;
  /** The resetKey the error was caught under. */
  at?: unknown;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = {};

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (state.error && state.at === undefined) return { at: props.resetKey };
    if (state.error && state.at !== props.resetKey) return { error: undefined, at: undefined };
    return null;
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Kept in the console for whoever looks (the page shows no stack); a report button is the "Something wrong?" form.
    console.error("A page failed to draw:", error, info.componentStack);
  }

  private retry = () => this.setState({ error: undefined, at: undefined });

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.variant === "panel") {
      return (
        <div className="empty" role="alert">
          <p className="pix muted">{PANEL_TANGLED}</p>
          <div className="empty-next">
            <p className="muted small">The rest of the page still works. Try again, or go home.</p>
            <div className="row">
              <button type="button" className="btn pix" onClick={this.retry}>TRY AGAIN</button>
              <Link className="btn btn-ghost pix" to="/">GO HOME</Link>
            </div>
          </div>
        </div>
      );
    }
    return <ErrorPage kind="load" onRetry={this.retry} />;
  }
}
