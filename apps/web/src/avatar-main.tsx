// Separate entry for /avatar.html so the editor can be viewed on its own without touching the app's routing.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AvatarEditorDemo } from "./pages/AvatarEditorDemo";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AvatarEditorDemo />
  </StrictMode>,
);
