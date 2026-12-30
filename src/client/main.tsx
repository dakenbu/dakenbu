import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { isTrainingPath } from "../shared/training-page";
import { captureInvitation } from "./tournament-invite";
import { capturePasswordReset } from "./pages/PasswordResetForm";
import { App } from "./App";
import { trainingPage } from "./training/route";
import "./index.css";
// Bundle the shared input here to save a request while keeping useTypingInput lazy.
import "./components/TypingInput";

capturePasswordReset();
captureInvitation();

// Fetch early, but let the app start even if the external stylesheet is slow.
const fonts = document.querySelector<HTMLLinkElement>("#webfonts");
if (fonts) fonts.rel = "stylesheet";

const rootEl = document.getElementById("root");
if (rootEl) {
  if (isTrainingPath(location.pathname)) void trainingPage.preload();
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
