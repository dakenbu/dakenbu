import { Link } from "../lib/router";

export function Footer() {
  return (
    <footer className="mt-16 border-t border-[#D6D3C7] bg-[#F7F6F0]">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-5 py-6 text-xs text-[#7E857F] sm:px-6">
        <div className="flex items-center gap-3">
          <Link to="/" className="font-bold text-[#202622] hover:text-[#176448]">
            打鍵部
          </Link>
          <span>© 2026 dakenbu</span>
        </div>

        <nav className="flex flex-wrap items-center gap-5">
          <Link to="/terms" className="transition hover:text-[#202622]">
            利用規約
          </Link>
          <Link to="/privacy" className="transition hover:text-[#202622]">
            プライバシーポリシー
          </Link>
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
