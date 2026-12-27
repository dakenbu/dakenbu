import { Link } from "../lib/router";
import { officialXAccount } from "../lib/site";
import { roomGuidePath, roomGuideTitle } from "../pages/room-guide";

// An exact repeat doesn't fire popstate. Keep keyboard focus with the title
// when the router scrolls back up from the footer.
function repeatArticle(path: string) {
  if (location.pathname === path && !location.search && !location.hash) {
    document.querySelector<HTMLElement>("main article h1")?.focus({ preventScroll: true });
  }
}

export function Footer() {
  const xAccount = officialXAccount();
  return (
    <footer className="mt-8 border-t border-[#D6D3C7] bg-[#F7F6F0] sm:mt-16">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-5 py-3 text-xs text-ink-muted sm:px-6 sm:py-6">
        <div className="flex items-center gap-3">
          <Link to="/" className="font-bold text-[#202622] hover:text-[#176448]">
            打鍵部
          </Link>
          <span>© 2026 dakenbu</span>
        </div>

        <nav aria-label="フッター" className="flex flex-wrap items-center gap-x-3 sm:gap-x-5 [&_a]:inline-flex [&_a]:min-h-8 [&_a]:items-center pointer-coarse:[&_a]:min-h-11">
          <Link to="/about" onNavigate={() => repeatArticle("/about")} className="font-bold text-pine hover:underline">打鍵部について</Link>
          <Link to="/docs/api" className="transition hover:text-[#202622]">番付API</Link>
          <Link to={roomGuidePath} className="transition hover:text-[#202622]">{roomGuideTitle}</Link>
          <Link to="/guide/romaji" onNavigate={() => repeatArticle("/guide/romaji")} className="transition hover:text-[#202622]">ローマ字入力ガイド</Link>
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
