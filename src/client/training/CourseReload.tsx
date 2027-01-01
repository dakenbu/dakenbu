import { useLayoutEffect, useSyncExternalStore } from "react";
import type { KanaSlot } from "./kana/history";

export type SaveState = "saved" | "saving" | "checking" | "clearing" | "unsaved";

type Retry = { checkFirst: boolean; refresh: () => void; run: () => void };

interface Props {
  slot: KanaSlot;
  roman: SaveState;
  retry?: Retry;
  current: () => boolean;
  sessionOnly?: boolean;
  context: "roman" | "kana" | "load";
}

const inactive = () => () => {};
const cannotRetry = "ほかの記録を上書きするおそれがあるため、この画面では保存し直せません。";

const checkTarget = "保存先を確認できませんでした。確認できたら、結果を保存し直せます。";

function RetryButton({ retry, label }: { retry: Retry; label: string }) {
  // The same action appears on the result and either course's update
  // screen. Check before showing it, wherever it was opened.
  useLayoutEffect(() => { retry.refresh(); }, []);
  return <button type="button" className="btn-keycap min-h-11 px-4 py-2 font-bold"
    onKeyDown={event => { if (event.repeat) event.preventDefault(); }} onClick={retry.run}>
    {retry.checkFirst ? "進捗を読み直す" : label}
  </button>;
}

// Reloading replaces both courses, even when the other one isn't mounted.
// Listen to its last write without importing the kana course on first visit.
export function CourseReload({ slot, roman, retry, current, sessionOnly, context }: Props) {
  const read = (): SaveState => slot.current?.reloadState ?? "saved";
  const kana = useSyncExternalStore(slot.current?.subscribe ?? inactive, read, read);
  const clearing = roman === "clearing" || kana === "clearing";
  const saving = clearing || roman === "checking" || roman === "saving" || kana === "saving";
  const unsaved = [
    roman === "unsaved" && "英字・ローマ字",
    kana === "unsaved" && "かな入力",
  ].filter(Boolean).join("と");
  const result = unsaved + "の結果を保存できませんでした。";
  const loss = kana === "unsaved" && roman !== "unsaved"
    ? "保存し直せないため、ページを更新すると消えます。"
    : "ページを更新すると、未保存の結果が消えます。";
  const member = sessionOnly ? "入室情報を保存できていないため、同じ参加者で再開できない場合があります。" : "";
  function reload() {
    const valid = () => !saving && current() && read() === kana;
    if (!valid()) return;
    if (unsaved) {
      if (!window.confirm(result + loss + member + "未保存の結果を破棄して更新しますか？")) {
        retry?.refresh();
        return;
      }
    } else if (member && !window.confirm(member + "ページを再読み込みしますか？")) return;
    if (valid()) location.reload();
  }
  return <span className="text-sm">
    {unsaved && <span className="my-2 block text-shu">
      <span className="block text-pretty">{result}</span>
      {roman === "unsaved" && (!retry || retry.checkFirst) &&
        <span className="block">{retry ? checkTarget : cannotRetry}</span>}
      {roman === "unsaved" && kana === "unsaved" && <span className="block">かな入力の結果は保存し直せません。</span>}
      <span className="block text-pretty">{loss}</span>
    </span>}
    {member && <span className="my-2 block text-shu">{member}</span>}
    {saving ? <span role="status">{clearing ? "履歴を消しています。" : roman === "checking" ? "保存先を確認しています。" : "進捗を保存しています。"}終わるまでこのページを開いたままお待ちください。</span>
      : unsaved ? <span className="mt-3 flex flex-wrap items-center justify-center gap-4">
        {retry && <RetryButton retry={retry} label="英字・ローマ字の結果を再保存" />}
        <button type="button" className="action-link" onClick={reload}><span>未保存の結果を破棄して更新</span></button>
      </span>
      : <>
        {!member && context === "roman" && <span className="my-3 block">練習を続けるには、ページを読み込み直してください。</span>}
        {!member && context === "kana" && "次の練習を始める前に"}
        <button type="button" className={!member && context === "roman" ? "btn-keycap px-5 py-2.5 font-bold" : "drill-link"}
          onKeyDown={event => { if (event.repeat) event.preventDefault(); }} onClick={reload}>ページを再読み込み</button>
        {!member && context === "kana" && "してください。"}
      </>}
  </span>;
}

export function ResultSave({ roman, retry, discard }: {
  roman: SaveState; retry?: Retry; discard: () => void;
}) {
  if (roman !== "unsaved") return <p role="status" className="my-4 text-sm">
    {roman === "checking" ? "保存先を確認しています。" : "進捗を保存しています。"}
  </p>;
  return <div className="my-5 text-sm">
    <p role="alert" className="text-pretty text-shu">
      今回の結果を保存できませんでした。{!retry ? cannotRetry : retry.checkFirst && checkTarget}
      ページを離れると、未保存の結果が消えます。
    </p>
    <div className="mt-3 flex flex-wrap items-center justify-center gap-4">
      {retry && <RetryButton retry={retry} label="今回の結果を保存し直す" />}
      <button type="button" className="action-link" onClick={discard}><span>結果を破棄して一覧へ</span></button>
    </div>
  </div>;
}
