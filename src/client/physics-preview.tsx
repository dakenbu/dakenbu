import { createRoot } from "react-dom/client";
import "./index.css";
import { DEFAULT_CHALLENGE, isChallengeId } from "./lib/challenges";
import ChallengePage from "./pages/ChallengePage";

// No app shell or network routes in the portable file. Hash links let all
// topics work from a single local copy even when the file has been renamed.
const root = createRoot(document.getElementById("root")!);
const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')!.href;
function showTopic() {
  const id = window.location.hash.slice(1) || document.documentElement.dataset.topic;
  const topic = id && isChallengeId(id) ? id : DEFAULT_CHALLENGE;
  root.render(<ChallengePage key={topic} topic={topic} standaloneIcon={icon} />);
}

window.addEventListener("hashchange", showTopic);
showTopic();
