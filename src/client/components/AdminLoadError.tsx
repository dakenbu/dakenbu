import { useLayoutEffect, useRef } from "react";
import { Link } from "../lib/router";

export function AdminLoadError({ message, status, retry }: {
  message: string; status?: number; retry: () => void;
}) {
  const unavailable = status === 403 || status === 404;
  const expired = status === 401;
  const notice = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    // The action that initiated a refresh may now be off-screen or inert.
    notice.current?.focus();
  }, []);
  return <section ref={notice} tabIndex={-1} className="mx-auto max-w-lg px-5 py-8 text-center text-sm">
    <p role="alert" className="text-shu">{expired ? "ログインの有効期限が切れました。" :
      unavailable ? "このルームは見つからないか、管理する権限がありません。" : message}</p>
    <div className="mt-4 flex flex-wrap justify-center gap-4">
      {expired ? <a className="font-bold text-pine underline" href="/login">ログインし直す</a> :
        unavailable ? <Link className="font-bold text-pine underline" to="/dashboard">ルーム一覧に戻る</Link> :
          <button type="button" className="btn-keycap min-h-11 px-4 py-2 font-bold" onClick={retry}>もう一度試す</button>}
    </div>
  </section>;
}
