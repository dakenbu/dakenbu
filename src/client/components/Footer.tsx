import { Link } from "../lib/router";
import { officialXAccount } from "../lib/site";
import { roomGuidePath, roomGuideTitle } from "../pages/room-guide";

// The router handles every change of URL, including leaving #contact.
// Only an exact repeat of /about needs an explicit return to the title.
function returnToAboutTitle() {
  if (location.pathname !== "/about" || location.search || location.hash) return;
  const title = document.getElementById("about-title");
  if (!title) return;
  window.scrollTo({ top: 0, behavior: "instant" });
  title.focus({ preventScroll: true });
}

export function Footer() {
  const xAccount = officialXAccount();
  return (
    <footer className="mt-16 border-t border-[#D6D3C7] bg-[#F7F6F0]">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-5 py-6 text-xs text-[#7E857F] sm:px-6">
        <div className="flex items-center gap-3">
          <Link to="/" className="font-bold text-[#202622] hover:text-[#176448]">
            打鍵部
          </Link>
          <span>© 2026 dakenbu</span>
        </div>

        <nav className="flex flex-wrap items-center gap-x-3 gap-y-2 sm:gap-5">
          <Link to="/about" onNavigate={returnToAboutTitle} className="font-bold text-pine hover:underline">打鍵部について</Link>
          <Link to="/docs/api" className="transition hover:text-[#202622]">番付API</Link>
          <Link to={roomGuidePath} className="transition hover:text-[#202622]">{roomGuideTitle}</Link>
          <Link to="/terms" className="transition hover:text-[#202622]">
            利用規約
          </Link>
          <Link to="/privacy" className="transition hover:text-[#202622]">
            プライバシーポリシー
          </Link>
          {xAccount && (
            <a
              href={`https://x.com/${xAccount}`}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`公式X（@${xAccount}、新しいタブで開く）`}
              className="font-bold text-[#176448] underline-offset-4 hover:underline"
            >
              公式X
            </a>
          )}
          <a
            href="https://github.com/dakenbu/dakenbu"
            target="_blank"
            rel="noreferrer"
            className="transition hover:text-[#202622]"
          >
            GitHub
          </a>
        </nav>
      </div>
    </footer>
  );
}
