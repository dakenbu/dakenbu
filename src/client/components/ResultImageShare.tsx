import { Image as ImageIcon } from "lucide-react";
import { type RefObject, useId, useRef, useState } from "react";
import { createResultImage, type ResultImageInput } from "../lib/result-image";
import { prepareResultShare } from "../lib/result-share";
import "./result-image-share.css";

type Preview = Awaited<ReturnType<typeof createResultImage>> & ReturnType<typeof prepareResultShare>;
type Status = "loading" | "failed" | "ready" | "copy" | "share" | "copied" | "copyError" | "shareError";

export function ResultImageShare(props: ResultImageInput & { figure: RefObject<SVGSVGElement | null> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const session = useRef(0);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const busy = status === "copy" || status === "share";
  const active = (id: number) => session.current === id && dialog.current?.open;

  async function generate() {
    const id = ++session.current;
    setPreview(null);
    setStatus("loading");
    try {
      const image = await createResultImage(props, props.figure.current);
      if (!active(id)) return;
      setPreview({ ...image, ...prepareResultShare(props, image.png) });
      setStatus("ready");
    } catch {
      if (active(id)) setStatus("failed");
    }
  }

  async function send(action: "copy" | "share") {
    const run = preview?.[action];
    const id = session.current;
    if (!preview || !run || busy || !active(id)) return;
    setStatus(action);
    try {
      // Call the browser API in this user gesture. The PNG and File are ready.
      await run();
    } catch (error) {
      if (!active(id)) return;
      if (action === "copy") setStatus("copyError");
      else {
        const cancelled = error && typeof error === "object" && "name" in error && error.name === "AbortError";
        setStatus(cancelled ? "ready" : "shareError");
      }
      return;
    }
    if (!active(id)) return;
    if (action === "share") {
      setStatus("ready");
      return;
    }
    setStatus("copied");
    try {
      window.open(preview.intent, "_blank", "noopener,noreferrer");
    } catch {
      // Even a successful noopener open can return null. Always offer the link.
    }
  }

  return <>
    <button type="button" className="btn-scissor-light max-w-full text-sm" aria-haspopup="dialog"
      onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        dialog.current!.showModal();
        void generate();
      }}>
      <span className="px-3 py-1.5"><ImageIcon size={16} aria-hidden />画像で共有</span>
    </button>
    <dialog className="result-share" ref={dialog} aria-labelledby={title}
      onClose={event => {
        if (event.currentTarget.open) return;
        ++session.current;
        setPreview(null);
      }}>
      <div className="result-share-head">
        <h3 id={title} className="text-base font-bold">画像で共有</h3>
        <button type="button" className="btn-scissor-light" onClick={() => dialog.current?.close()}>
          <span>閉じる</span>
        </button>
      </div>
      <div className="result-share-body">
        {status === "loading" && <p role="status">画像を作成中…</p>}
        {status === "failed" && <>
          <p role="alert">画像を作成できませんでした。記録票から文章を共有することもできます。</p>
          <button type="button" className="btn-scissor-light" onClick={generate}><span>もう一度作る</span></button>
        </>}
        {preview && <>
          <img className="result-share-preview" src={preview.url} alt={preview.alt}
            onError={() => { setPreview(null); setStatus("failed"); }} />
          {preview.note && <p className="font-bold" role="status">{preview.note}</p>}
          <div className="result-share-actions">
            {preview.copy && <div>
              <button type="button" className="btn-scissor" disabled={busy} onClick={() => void send("copy")}>
                <span>画像をコピーしてXを開く</span>
              </button>
              <p>Xの投稿欄に ⌘V または Ctrl+V で画像を貼り付けてください。</p>
              {status === "copy" && <p role="status">コピー中…</p>}
              {status === "copyError" && <p role="alert">コピーできませんでした。「画像を保存」をお使いください。</p>}
              {status === "copied" && <p role="status">コピーしました。投稿画面が開かない場合は
                <a href={preview.intent} target="_blank" rel="noopener noreferrer" className="font-bold text-pine underline">Xを開く</a>
              </p>}
            </div>}
            {preview.share && <div className="result-share-native">
              <button type="button" className="btn-scissor" disabled={busy} onClick={() => void send("share")}>
                <span>共有先を選ぶ</span>
              </button>
              <p>共有先で画像と投稿文を確認してください。</p>
              {status === "shareError" && <p role="alert">共有できませんでした。「画像を保存」をお使いください。</p>}
            </div>}
          </div>
          <div>
            <a className="btn-scissor-light" download={preview.name} href={preview.url}><span>画像を保存</span></a>
            <p>保存したPNGはXの投稿画面で添付できます。</p>
          </div>
        </>}
      </div>
    </dialog>
  </>;
}
