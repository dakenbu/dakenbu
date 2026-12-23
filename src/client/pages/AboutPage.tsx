import { useState } from "react";
import { CHALLENGES } from "../lib/challenges";
import { Link, restoreArticlePosition } from "../lib/router";
import { siteOrigin } from "../lib/site";

const link = "inline-block font-bold text-pine underline underline-offset-4 hover:text-ink";
const heading = "mb-3 border-l-4 border-pine pl-3 text-lg font-bold text-ink";

function focusAddress(anchor: HTMLAnchorElement | null) {
  anchor?.focus({ preventScroll: true });
}

function ContactEmail() {
  const [address, setAddress] = useState("");
  // Keep the plain address out of static assets and create the link only on request.
  return (
    <div className="mt-3 flex min-h-11 flex-wrap items-center gap-2">
      {address ? (
        <a ref={focusAddress} className={`${link} py-2 text-base`} href={`mailto:${address}`}>{address}</a>
      ) : (
        <>
          <button type="button" className="btn-keycap-light min-h-11 px-4 text-sm font-bold"
            onClick={() => setAddress(atob("YXNrQGRha2VuYnUuY29t"))}>
            メールアドレスを表示
          </button>
          <span className="text-xs text-ink-muted">（スパム対策）</span>
        </>
      )}
    </div>
  );
}

export default function AboutPage() {
  // A self-hosted instance has its own operator and handles its own users' data.
  const official = siteOrigin() === "https://dakenbu.com";
  return (
    <article ref={restoreArticlePosition} className="mx-auto max-w-3xl px-5 py-10 text-sm leading-7 text-ink sm:px-6 sm:py-12 sm:text-base sm:leading-8">
      <Link to="/" className="text-sm text-ink-muted hover:underline">← 打鍵部トップへ</Link>
      <h1 className="mt-4 border-b-2 border-ink pb-4 text-2xl font-bold">打鍵部について</h1>
      <p className="mt-6 text-base font-bold leading-relaxed sm:text-lg">
        打鍵部は、ひとりでも仲間とも楽しめる<span className="inline-block">タイピング練習サイトです。</span>
      </p>
      <p className="mt-3">
        「摩擦は無視する」「あとは自明である」。
        <Link className={link} to={CHALLENGES.physics.path}>物理あるある</Link>では、
        こうした言葉を60秒間でいくつ打てるか試せます。物理の知識もアカウント登録もいりません。
      </p>
      <p className="mt-3">
        研究室やゼミの仲間とは、
        <Link className={link} to="/guide/start">ルーム</Link>で同じ問題集に挑戦できます。
        好きな時間に練習して、今週の最高得点を番付で見比べられます。
      </p>

      {official && (
        <section className="mt-9">
          <h2 className={heading}>開発・運営</h2>
          <p className="font-bold">藤本 純治<span className="ml-3 inline-block text-sm font-medium text-ink-muted">ふじもと じゅんじ</span></p>
          <p className="mt-2">
            埼玉大学で物性物理学の理論研究をしています。
            打鍵部は私が個人で開発し、私費で運営しています。埼玉大学の公式サービスではありません。
          </p>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm">
            <a className={link} href="https://jfujimo.to/" rel="noreferrer">個人ウェブサイト</a>
            <a className={link} href="https://spin.eeap.saitama-u.ac.jp/" rel="noreferrer">藤本研究室</a>
            <a className={link} href="https://github.com/dakenbu/dakenbu" rel="noreferrer">ソースコード（GitHub）</a>
          </div>
          <p className="mt-4">
            サイトの公開とデータの保存には Cloudflare を利用しています。
            保存する情報やその使い道は、<Link className={link} to="/privacy">プライバシーポリシー</Link>にまとめています。
          </p>
        </section>
      )}

      <section id="contact" tabIndex={-1} className="mt-9 scroll-mt-28">
        <h2 className={heading}>お問い合わせ</h2>
        {official ? (
          <>
            <p>運営者へのお問い合わせ、個人情報に関するご相談、記録の削除依頼はメールでお送りください。</p>
            <ContactEmail />
          </>
        ) : (
          <p>個人情報の取り扱いに関するご相談や記録の削除依頼は、ご利用のサイトの運営者にご連絡ください。</p>
        )}
        <p className="mt-3">
          不具合の報告やご要望は、
          <a className={link} href="https://github.com/dakenbu/dakenbu/issues" rel="noreferrer">GitHub Issues</a>
          でも受け付けています。投稿は公開されます。個人情報やルームの招待URL、合言葉は書かないでください。
        </p>
      </section>
    </article>
  );
}
