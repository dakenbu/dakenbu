import { createRoot } from "react-dom/client";
import "./index.css";
import ChallengePage from "./pages/ChallengePage";

// No app shell or network routes in the portable file. Hash links let both
// topics work from a single local copy even when the file has been renamed.
const root = createRoot(document.getElementById("root")!);
const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')!.href;
function showTopic() {
  const id = window.location.hash.slice(1) || document.documentElement.dataset.topic;
  const topic = id === "physics" ? "physics" : "quantum";
  root.render(<ChallengePage key={topic} topic={topic} standaloneIcon={icon} />);
}

window.addEventListener("hashchange", showTopic);
showTopic();
