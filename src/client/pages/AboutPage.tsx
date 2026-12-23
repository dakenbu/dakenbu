import { useState } from "react";
import { IssueNotice } from "../components/IssueNotice";
import { CHALLENGES } from "../lib/challenges";
import { navigationFocus, Link, restoreArticlePosition } from "../lib/router";
import { contactPageUrl, isOfficialSite } from "../lib/site";

const link = "inline-block font-bold text-pine underline underline-offset-4 hover:text-ink";
const operatorLinks = [
  ["個人ウェブサイト", "https://jfujimo.to/"],
  ["藤本研究室", "https://spin.eeap.saitama-u.ac.jp/"],
  ["ソースコード（GitHub）", "https://github.com/dakenbu/dakenbu"],
] as const;
const heading = "mb-3 border-l-4 border-pine pl-3 text-lg font-bold text-ink";
const readingFocus = "focus-visible:outline-2 focus-visible:outline-pine focus-visible:outline-offset-4";

function focusAddress(anchor: HTMLAnchorElement | null) {
  anchor?.focus({ preventScroll: true });
}

function restoreAboutPosition(article: HTMLElement | null) {
  if (!article) return;
  let current = location.href;
  // An in-article link disappears on navigation. On return, resume from the
  // saved position if focus is still on the body. Leave new visits alone.
  const resume = history.state?.articleTop != null ? document.body : null;
  let cleanup = restoreArticlePosition(article, navigationFocus() ?? resume);

  // Back and Forward between the title and contact reuse the mounted article.
  const revisit = () => {
    if (location.pathname.replace(/\/$/, "") !== "/about" || location.href === current) return;
    current = location.href;
    cleanup?.();
    cleanup = restoreArticlePosition(article, document.activeElement);
  };
  window.addEventListener("popstate", revisit);
  return () => {
    window.removeEventListener("popstate", revisit);
    cleanup?.();
  };
}

function ContactEmail() {
  const [address, setAddress] = useState("");
  // A public alias. This discourages simple text harvesters, not script execution.
  return (
    <div className="mt-3 flex min-h-11 flex-wrap items-center gap-2">
      {address ? (
        <a ref={focusAddress} className={`${link} min-h-11 py-2 text-base leading-7`} href={`mailto:${address}`}>{address}</a>
      ) : (
        <>
          <button type="button" className="btn-keycap-light min-h-11 px-4 text-sm font-bold"
            onClick={() => setAddress(atob("YXNrQGRha2VuYnUuY29t"))}>
            メールアドレスを表示
          </button>
          <span className="text-xs text-ink-muted">迷惑メール対策</span>
        </>
      )}
    </div>
  );
}

function SiteContact() {
  const url = contactPageUrl();
  return (
    <>
      <p>個人情報に関するご相談や記録の削除依頼は、ご利用のサイトの運営者にご連絡ください。</p>
      {url ? (
        <a href={url} className={`${link} mt-2 min-h-11 py-2`} rel="noreferrer">運営者に問い合わせる</a>
      ) : (
        <p className="mt-2">連絡先がわからない場合は、ルームの作成者や、このサイトを紹介した方にお尋ねください。</p>
      )}
    </>
  );
}

export default function AboutPage() {
  const official = isOfficialSite();
  return (
    <article data-restore-links ref={restoreAboutPosition} className="mx-auto max-w-3xl px-5 py-10 text-sm leading-7 text-ink sm:px-6 sm:py-12 sm:text-base sm:leading-8">
      <Link to="/" className="text-sm text-ink-muted hover:underline">← 打鍵部トップへ</Link>
      <h1 id="about-title" tabIndex={-1}
        className={`mt-4 border-b-2 border-ink pb-4 text-2xl font-bold ${readingFocus}`}>
        打鍵部について
      </h1>
      <p tabIndex={-1} className={`mt-6 text-base font-bold leading-relaxed sm:text-lg ${readingFocus}`}>
        打鍵部は、ひとりでも仲間とも楽しめる<span className="inline-block">タイピング練習サイトです。</span>
      </p>
      <p tabIndex={-1} className={`mt-3 ${readingFocus}`}>
        研究室やゼミの仲間とは、
        <Link className={link} to="/guide/start">ルーム</Link>で同じ問題集に挑戦できます。好きな時間に練習して、今週の最高得点を番付で見比べられます。
      </p>
      <p tabIndex={-1} className={`mt-3 ${readingFocus}`}>
        「摩擦は無視する」「あとは自明である」。
        <Link className={link} to={CHALLENGES.physics.path}>物理あるある</Link>では、こうした言葉を60秒間でいくつ打てるか試せます。物理の知識もアカウント登録もいりません。
      </p>

      {official && (
        <section className="mt-9">
          <h2 tabIndex={-1} className={`${heading} ${readingFocus}`}>開発・運営</h2>
          <p className="font-bold">藤本 純治<span className="ml-3 inline-block text-sm font-medium text-ink-muted">ふじもと じゅんじ</span></p>
          <p className="mt-2">
            埼玉大学で物性物理学の理論研究をしています。打鍵部は私が個人で開発し、私費で運営しています。埼玉大学の公式サービスではありません。
          </p>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm">
            {operatorLinks.map(([title, url]) => (
              <span key={url} tabIndex={-1} className={`flex ${readingFocus}`}>
                <a className={`${link} py-3 sm:py-1`} href={url} rel="noreferrer">{title}</a>
              </span>
            ))}
          </div>
          <p tabIndex={-1} className={`mt-4 ${readingFocus}`}>
            サイトの公開とデータの保存には Cloudflare を利用しています。保存する情報やその使い道は、<Link className={link} to="/privacy">プライバシーポリシー</Link>にまとめています。
          </p>
        </section>
      )}

      <section id="contact" tabIndex={-1} className={`mt-9 scroll-mt-28 ${readingFocus}`}>
        <h2 className={heading}>お問い合わせ</h2>
        {official ? (
          <>
            <p>運営者へのお問い合わせ、個人情報に関するご相談、記録の削除依頼はメールでお送りください。</p>
            <ContactEmail />
          </>
        ) : <SiteContact />}
        <div tabIndex={-1} className={readingFocus}><IssueNotice /></div>
      </section>
    </article>
  );
}
