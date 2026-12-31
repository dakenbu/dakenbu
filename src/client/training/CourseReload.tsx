import { useSyncExternalStore } from "react";
import type { KanaSlot } from "./kana/history";

export type SaveState = "saved" | "saving" | "clearing" | "unsaved";

interface Props {
  slot: KanaSlot;
  roman: SaveState;
  retry?: () => void;
  current: () => boolean;
  sessionOnly?: boolean;
  context: "roman" | "kana" | "load";
}

const inactive = () => () => {};

// Reloading replaces both courses, even when the other one isn't mounted.
// Listen to its last write without importing the kana course on first visit.
export function CourseReload({ slot, roman, retry, current, sessionOnly, context }: Props) {
  const read = (): SaveState => slot.current?.reloadState ?? "saved";
  const kana = useSyncExternalStore(slot.current?.subscribe ?? inactive, read, read);
  const clearing = roman === "clearing" || kana === "clearing";
  const saving = clearing || roman === "saving" || kana === "saving";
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
      if (!window.confirm(result + loss + member + "未保存の結果を破棄して更新しますか？")) return;
    } else if (member && !window.confirm(member + "ページを再読み込みしますか？")) return;
    if (valid()) location.reload();
  }
  return <span className="text-sm">
    {unsaved && <span className="my-2 block text-shu">
      <span className="block text-pretty">{result}</span>
      {roman === "unsaved" && (!retry ? <span className="block">この画面では保存し直せません。</span>
        : kana === "unsaved" && <span className="block">かな入力の結果は保存し直せません。</span>)}
      <span className="block text-pretty">{loss}</span>
    </span>}
    {member && <span className="my-2 block text-shu">{member}</span>}
    {saving ? <span role="status">{clearing ? "履歴を消しています。" : "進捗を保存しています。"}終わるまでこのページを開いたままお待ちください。</span>
      : unsaved ? <span className="mt-3 flex flex-wrap items-center justify-center gap-4">
        {retry && <button type="button" className="btn-keycap min-h-11 px-4 py-2 font-bold"
          onClick={retry}>英字・ローマ字の結果を再保存</button>}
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
