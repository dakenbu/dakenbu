import { Check, Copy } from "lucide-react";
import { type ReactNode, useState } from "react";
import { copyToClipboard } from "../lib/clipboard";

export function CopyResult({ text, online, imageShare, inScorecard = false }: {
  text: string | (() => string);
  online: boolean;
  imageShare?: ReactNode;
  inScorecard?: boolean;
}) {
  const [status, setStatus] = useState<"ready" | "copied" | "manual">("ready");
  const copied = status === "copied";
  const current = () => typeof text === "function" ? text() : text;
  const shareLink = () => `https://x.com/intent/tweet?text=${encodeURIComponent(current())}`;
  const actions = (
    <>
      {online && <>
        <a
          href={shareLink()}
          onClick={e => { e.currentTarget.href = shareLink(); }}
          target="_blank"
          rel="noopener noreferrer"
          className="action-link"
        >
          <span>Xで共有</span>
        </a>
        {imageShare}
      </>}
      <button
        type="button"
        className="action-link"
        onClick={async () => setStatus((await copyToClipboard(current())) ? "copied" : "manual")}
      >
        <span>
          {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
          <span aria-live="polite">{copied ? "コピーしました" : "結果をコピー"}</span>
        </span>
      </button>
    </>
  );
  return (
    <>
      {inScorecard ? (
        <div role="group" aria-label="結果の共有" className="result-share-links">
          {actions}
        </div>
      ) : actions}
      {status === "manual" && (
        <label className="w-full text-xs text-ink-muted">
          下の文章を選んでコピーしてください
          <textarea
            className="mt-2 block w-full rounded border border-rule bg-paper-white p-3 text-base"
            readOnly
            rows={4}
            value={current()}
            onCopy={event => {
              const latest = current();
              if (latest === event.currentTarget.value) return;
              event.preventDefault();
              event.clipboardData.setData("text/plain", latest);
            }}
            onFocus={(e) => e.currentTarget.select()}
          />
        </label>
      )}
    </>
  );
}
