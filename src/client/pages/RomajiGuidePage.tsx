import { Search, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { BASE_KANA_MAP, DIGRAPH_KANA_MAP } from "../../shared/typing-engine";
import { useSoundSettings } from "../components/PracticeSettings";
import { RomajiSoundToggle, RomajiTrial } from "../components/RomajiTrial";
import { Link, navigatedWithinSite, navigationFocus, restoreArticleHistory } from "../lib/router";
import { soundEngine } from "../lib/sound";
import { groups, lookupRomaji, spellings, type Trial, words } from "./romaji-guide";
import "./romaji-guide.css";

function TrialDialog({ kana, example, onClose }: Trial & { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState("");
  const examples = spellings[kana] ?? words[kana];
  const split = example && !examples.includes(example) ? example : undefined;
  const { enabled } = useSoundSettings();
  useLayoutEffect(() => {
    dialog.current!.showModal();
    if (window.matchMedia?.("(pointer: fine)").matches) input.current?.focus();
  }, []);

  return (
    <dialog ref={dialog} className="practice-settings romaji-dialog" aria-labelledby="trial-title" onClose={onClose}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <div>
        <header>
          <h2 id="trial-title">「{kana}」を試す</h2>
          <button type="button" aria-label="閉じる" className="min-w-[44px]" onClick={() => dialog.current?.close()}><X size={20} /></button>
        </header>
        <div className="settings-body" onMouseDown={event => {
          if (document.activeElement === input.current && (event.target as Element).closest("button")) event.preventDefault();
        }}>
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <p className="font-bold">打ち方の例</p>
            <div className="practice-tools"><RomajiSoundToggle enabled={enabled} /></div>
          </div>
          <div className="flex flex-wrap gap-3 font-mono text-lg text-pine">
            {examples.map(keys => <code key={keys}>{keys}</code>)}
          </div>
          {DIGRAPH_KANA_MAP[kana] && <p className="mt-2 text-ink-muted">
            「{kana[0]}」と「{kana[1]}」に分けて <code>{split ?? BASE_KANA_MAP[kana[0]][0] + BASE_KANA_MAP[kana[1]][0]}</code> とも打てます。
          </p>}
          {soundEngine.hasStorageError()
            ? <span role="alert" className="text-shu">打鍵音の設定を保存できませんでした。</span>
            : <p className="mt-2 text-xs text-ink-muted">試し打ちは成績に残りません。打鍵音の設定は全練習で共通です。</p>}
          <RomajiTrial kana={kana} spellings={examples} example={example} input={input} typed={typed} setTyped={setTyped} />
        </div>
      </div>
    </dialog>
  );
}

type TryKana = (trial: Trial) => void;

const link = "inline-flex min-h-11 items-center font-bold text-pine underline underline-offset-4 hover:text-ink";
const heading = "text-lg font-bold text-pine";

function savedGroup() {
  const label: unknown = history.state?.romajiGroup;
  return typeof label === "string" && Object.hasOwn(groups, label) ? label : "よく使う";
}

function Lookup({ onTry }: { onTry: TryKana }) {
  const [group, setGroup] = useState(savedGroup);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const { term, rows } = lookupRomaji(query, group);

  // Each in-page link can create a new history entry. Keep its category so
  // Back restores the long table before scrolling. Never store search text.
  useLayoutEffect(() => {
    if (group === savedGroup()) return;
    try { history.replaceState({ ...history.state, romajiGroup: group }, ""); }
    catch { /* The document may already be inactive. */ }
  });

  return (
    <section id="lookup" tabIndex={-1} aria-labelledby="table-heading" className="min-w-0 scroll-mt-28">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id="table-heading" className={heading}>ローマ字対応表</h2>
        <Link to="#tips" className={`${link} text-sm lg:sr-only lg:focus:not-sr-only`}>「ん」「っ」のコツ ↓</Link>
      </div>
      <div className="mt-3 flex min-h-12 items-center gap-2 rounded border border-rule-strong bg-paper-white pl-3 focus-within:outline-2 focus-within:outline-pine">
        <Search className="shrink-0 text-ink-muted" size={19} aria-hidden />
        <input ref={search} type="search" aria-label="かな・ローマ字で検索" autoComplete="off" autoCapitalize="off" spellCheck={false}
          placeholder="かな・ローマ字で検索" value={query} onChange={event => setQuery(event.target.value)}
          className="min-h-11 min-w-0 flex-1 text-base outline-none placeholder:text-ink-muted [&::-webkit-search-cancel-button]:hidden" />
        {query && <button type="button" aria-label="検索をクリア" className="grid size-11 shrink-0 cursor-pointer place-items-center text-pine"
          onClick={() => { setQuery(""); search.current?.focus(); }}><X size={18} aria-hidden /></button>}
      </div>
      {!term && <div role="group" aria-label="対応表の種類" className="mt-2 flex flex-wrap justify-between gap-x-1 sm:justify-start sm:gap-x-5">
        {Object.keys(groups).map(label => (
          <button key={label} type="button" aria-pressed={group === label} onClick={() => setGroup(label)}
            className="min-h-11 min-w-[44px] cursor-pointer border-b-[3px] border-transparent text-[.8125rem] sm:text-sm font-bold text-ink-muted hover:text-pine aria-pressed:border-pine aria-pressed:text-pine">
            {label}
          </button>
        ))}
      </div>}
      <p role="status" className={term ? "mt-2 flex min-h-11 items-center text-sm text-ink-muted" : "sr-only"}>
        {term ? "全項目から検索" : group}　{rows.length}件
      </p>
      {rows.length === 0 ? <p className="border-t border-rule py-5">一致する打ち方がありません。かな1〜2文字か、ローマ字の最初の数文字で探してみてください。</p> :
        <div className="romaji-table"><table aria-labelledby="table-heading" className="w-full table-fixed text-left text-sm">
          <thead className="border-y border-rule bg-paper-sub text-ink-muted">
            <tr>
              <th scope="col" className="w-1/5 py-2 pl-2">文字</th>
              <th scope="col" className="w-1/5">表示例</th>
              <th scope="col">ほかの打ち方</th>
              <th scope="col" className="w-1/5"><span className="sr-only">試し打ち</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ kana, example }) => {
              const [first, ...others] = spellings[kana];
              if (example && !spellings[kana].includes(example)) others.push(example);
              return (
                <tr key={kana}>
                  <th scope="row">{kana}</th>
                  <td><span aria-hidden>表示例</span><code>{first}</code></td>
                  <td>
                    {others.length > 0 && <span aria-hidden>ほかの打ち方</span>}
                    {others.map(keys => <code key={keys}>{keys}</code>)}
                  </td>
                  <td>
                    <button type="button" aria-label={`「${kana}」を試す`} aria-haspopup="dialog"
                      onClick={() => onTry({ kana, example })}>試す</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table></div>}
      {rows.length > 15 && <Link to="#lookup" className={`${link} mt-2`}>検索に戻る ↑</Link>}
    </section>
  );
}

function Tips({ onTry }: { onTry: TryKana }) {
  function example(kana: string, keys = words[kana][0]) {
    return <button type="button" className={`${link} cursor-pointer`} aria-haspopup="dialog" onClick={() => onTry({ kana, example: keys })}>{kana}を試す</button>;
  }
  return (
    <section id="tips" tabIndex={-1} aria-labelledby="tips-heading" className="min-w-0 scroll-mt-28 text-sm leading-7">
      <h2 id="tips-heading" className={heading}>迷いやすい打ち方</h2>
      <div className="mt-3 divide-y divide-dashed divide-rule border-t-2 border-pine [&>section]:pt-4 [&>section]:pb-2 [&_h3]:mb-1 [&_h3]:text-base [&_h3]:font-bold [&_code]:font-bold [&_code]:text-pine">
        <section>
          <h3>「ん」は <code>n</code> を何回打つ？</h3>
          <p>「かんじ」は <code>kanji</code> のように、<code>n</code> 1回で打てます。次のキーが <code className="inline-block">a i u e o y n</code> のどれかなら、<code>n</code> を2回打ちます。「ほんや」は <code>honnya</code> です。</p>
          <p>お題の最後の「ん」も <code>nn</code> です。<code>nn</code> の代わりに <code>xn</code> や <code>n'</code> も使えます。</p>
          <div className="flex flex-wrap gap-x-4">{example("かんじ")}{example("ほんや")}</div>
        </section>
        <section>
          <h3>小さい「っ」</h3>
          <p>「きって」は次の <code>t</code> を重ねて <code>kitte</code>。「っ」だけを <code>ltu</code> や <code>xtu</code> と打っても正解です。</p>
          {example("きって")}
        </section>
        <section>
          <h3>「しゃ」を分けて打つ</h3>
          <p><code>sha</code> や <code>sya</code> のほかに、「し」<code>si</code> と「ゃ」<code>lya</code> を続けて <code>silya</code> と打てます。小さい文字を単独で打つときは <code>l</code> か <code>x</code> で始めます。</p>
          {example("しゃ", "silya")}
        </section>
        <section>
          <h3>長音と記号</h3>
          <p>「コーヒー」の「ー」はハイフン <code>-</code> です。読点「、」はコンマ <code>,</code>、句点「。」はピリオド <code>.</code>、中黒「・」はスラッシュ <code>/</code> で打ちます。</p>
          {example("コーヒー")}
        </section>
      </div>
      <Link to="#lookup" className={`${link} lg:sr-only lg:focus:not-sr-only`}>対応表に戻る ↑</Link>
    </section>
  );
}

function restoreGuide(article: HTMLElement | null) {
  return restoreArticleHistory(article, navigationFocus() ?? (navigatedWithinSite() ? document.body : null));
}

export default function RomajiGuidePage() {
  const [trial, setTrial] = useState<Trial & { id: number }>();
  // A native dialog may dispatch close after the next trial has opened.
  function openTrial(next: Trial) {
    setTrial(previous => ({ ...next, id: (previous?.id ?? 0) + 1 }));
  }
  return (
    <article ref={restoreGuide} className="romaji-guide mx-auto max-w-5xl px-[min(1rem,5vw)] pt-1 pb-5 text-ink sm:px-6 sm:py-5">
      <Link to="/" className="inline-flex min-h-11 items-center text-sm text-ink-muted hover:underline">← 打鍵部トップへ</Link>
      <h1 tabIndex={-1} className="mt-2 border-b-2 border-ink pb-3 text-2xl font-bold focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-pine sm:text-3xl">ローマ字入力ガイド</h1>
      <p className="mt-4 text-base leading-7">
        「じ」は <code className="font-bold text-pine">ji</code> でも <code className="font-bold text-pine">zi</code> でも正解です。
        練習画面のローマ字は一例です。
      </p>
      <div className="mt-3 grid gap-y-8 sm:mt-6 lg:grid-cols-[1.55fr_1fr] lg:gap-x-12">
        <Lookup onTry={openTrial} />
        <Tips onTry={openTrial} />
      </div>
      {trial && <TrialDialog key={trial.id} {...trial} onClose={() => setTrial(undefined)} />}
    </article>
  );
}
