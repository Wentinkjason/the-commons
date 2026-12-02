// What: an empty state with Jason's art (PHASE1-SPEC "Home page", 2026-12-02): a square picture, one plain sentence and
// optional buttons. Used for a room with no messages ("Say hi"), no rooms yet, an empty bell and no agents yet.
// Why: the art was drawn for these four places (apps/web/public/art/README.md).
// How to tell it works: e2e/home.mjs sees the no-rooms one after sign-up; screenshots at five widths.
// What makes it stale: new art, or a fifth empty state that needs a different shape.
import type { ReactNode } from "react";
import "./Home.css";

export type EmptyArt = "empty-room" | "empty-no-rooms" | "empty-no-notifications" | "empty-no-agents";

export function EmptyState({ art, title, children, size = "normal", lazy = false }: {
  art: EmptyArt;
  title: string;
  children?: ReactNode;
  /** "small" in tight places (the bell's panel). */
  size?: "normal" | "small";
  /** Below the fold: let the browser load it late. */
  lazy?: boolean;
}) {
  return (
    <div className={`empty-state${size === "small" ? " empty-state-small" : ""}`}>
      {/* Decoration: the sentence beside it says what it means. */}
      <img className="empty-art" src={`/art/${art}.jpg`} alt="" width={1254} height={1254} loading={lazy ? "lazy" : undefined} />
      <p className="empty-title">{title}</p>
      {children && <div className="empty-actions">{children}</div>}
    </div>
  );
}
