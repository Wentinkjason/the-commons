// Separate entry for /avatar.html so the editor can be viewed on its own without touching the app's routing.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AvatarEditorDemo } from "./pages/AvatarEditorDemo";
import { installDropGuard } from "./components/composer-pictures";

// Uploads spec F0 (2026-12-03): a file dropped on this page is never opened in the tab, as in the app (main.tsx).
installDropGuard(window);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AvatarEditorDemo />
  </StrictMode>,
);
