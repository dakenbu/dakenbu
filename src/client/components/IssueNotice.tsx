import { PageLinkIcon } from "./PageLinkIcon";

export function IssueNotice({ newTab = false }: { newTab?: boolean }) {
  return (
    <p className="mt-3">
      打鍵部の不具合やご要望は、
      <a
        href="https://github.com/dakenbu/dakenbu/issues"
        className="inline-flex items-center gap-0.5 font-bold text-pine underline underline-offset-4 hover:text-ink"
        target={newTab ? "_blank" : undefined}
        rel="noreferrer"
      >
        GitHub Issues{newTab && <PageLinkIcon newTab />}
      </a>に投稿できます。<strong className="text-ink">投稿は一般に公開されます。</strong>
      メールアドレスなどの個人情報、ルームの招待URLや合言葉、Webhook URL、番付APIの専用キーは書かないでください。
    </p>
  );
}
