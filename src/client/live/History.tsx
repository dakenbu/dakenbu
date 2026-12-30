import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ChevronDown, History as HistoryIcon } from "lucide-react";
import type { LiveHistory } from "../../shared/room-live";
import type { LiveSession } from "./session";
import { FixedRecords } from "./FixedRelayBoard";
import { Results } from "./RoundView";
import { Verdict } from "./TeamLabel";

const stamp = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
});

type ReadingPlace = { revision: number; phase: string; selected: string; top?: number; inside: number };

// A reader who starts doing something else during reconnection or while
// waiting for the new rows should not be taken away from that control.
function yieldToInput(place?: ReadingPlace) {
  if (place?.top === undefined) return;
  const cancel = () => { place.top = undefined; };
  const input = ["pointerdown", "wheel", "touchmove", "keydown"];
  for (const key of input) window.addEventListener(key, cancel, { passive: true, capture: true });
  return () => { for (const key of input) window.removeEventListener(key, cancel, true); };
}

type HistoryProps = { session: LiveSession; temporary: boolean };

function HistoryPage({ session, temporary, selected, select, oldest, place, expandedFor, expand }: HistoryProps & {
  expandedFor?: number; expand: (revision?: number) => void;
  place: RefObject<ReadingPlace | undefined>;
  selected?: string; select: (id?: string) => void; oldest: RefObject<number | undefined>;
}) {
  const [data, setData] = useState<LiveHistory>();
  const [page, setPage] = useState<{ before?: number }>({});
  const [status, setStatus] = useState<"loading" | "error" | "done">("loading");
  const { view } = session.snapshot();
  const relay = view?.relay;

  // Keep the table open while the same results are available, including
  // during the next game or after cancellation. Only restore the outer
  // page in the same phase, so new announcements remain visible.
  const sheet = useRef<HTMLDivElement>(null);
  const ranking = useRef<HTMLDivElement>(null);
  const revision = view?.series?.rounds.length;
  const phase = view?.series?.cancelled ? "cancelled" : view?.round?.kind ?? "final";
  useLayoutEffect(() => {
    if (!revision || !selected) return;
    const saved = place.current;
    const prior = saved?.revision === revision && saved.selected === selected ? saved : undefined;
    if (status !== "done") return yieldToInput(prior);
    const element = sheet.current;
    if (!element) return;
    const table = ranking.current;
    if (prior && table) table.scrollTop = prior.inside;
    if (prior?.phase === phase && prior.top !== undefined) {
      window.scrollBy({ top: element.getBoundingClientRect().top - prior.top, behavior: "instant" });
    }
    const remember = () => {
      const { top, bottom } = element.getBoundingClientRect();
      place.current = { revision, phase, selected, inside: table?.scrollTop ?? 0,
        top: bottom > 0 && top < window.innerHeight ? top : undefined };
    };
    remember();
    window.addEventListener("scroll", remember, { passive: true });
    table?.addEventListener("scroll", remember, { passive: true });
    return () => {
      window.removeEventListener("scroll", remember);
      table?.removeEventListener("scroll", remember);
    };
  }, [place, revision, phase, selected, status]);

  useEffect(() => {
    const control = new AbortController();
    const timer = window.setTimeout(() => {
      control.abort();
      setStatus("error");
    }, 8000);
    void session.history(page.before, control.signal).then(response => {
      if (control.signal.aborted) return;
      setData(prior => page.before && prior ? { ...response, results: [...prior.results, ...response.results] } : response);
      // New results can push a previously visible round onto another
      // page. Restore through its timestamp using freshly authorized data.
      if (oldest.current !== undefined && response.before && response.before > oldest.current &&
          (!page.before || response.before < page.before)) {
        setPage({ before: response.before });
        return;
      }
      oldest.current = response.results.at(-1)?.revealedAt ?? oldest.current;
      setStatus("done");
    }).catch(() => {
      if (!control.signal.aborted) setStatus("error");
    }).finally(() => window.clearTimeout(timer));
    return () => {
      control.abort();
      window.clearTimeout(timer);
    };
  }, [session, page, oldest]);

  return <div className="border-t border-rule p-4 text-sm sm:px-6">
    <p className="mb-3 text-ink-muted">{temporary
      ? "一時ルームが終了すると、すべての成績が消えます。"
      : "管理者が保存を選んだ回の番付です。管理者は全回、参加者は自分が参加した回を見られます。"}</p>
    {status === "done" && data?.fixedRelay && view?.fixedRelay?.result && data.fixedRelay.id === view.fixedRelay.id &&
      <FixedRecords rows={data.fixedRelay.rows} />}
    {status === "done" && !data?.fixedRelay && !data?.results.length && <p role="status" className="py-3">まだ見られる履歴はありません。</p>}
    {data?.results.map(round => {
      const cup = view?.cup?.rounds.find(item => item.number === round.number);
      if (view?.cup && (!cup || (!view.owner && !round.participant))) return null;
      if (relay && (!relay.watch?.results.some(item => item.leg === round.number) ||
          (!view?.owner && (relay.me?.leg !== round.number || relay.me.absent)))) return null;
      const me = round.rows.find(r => r.me);
      const open = selected === round.id;
      return <div key={round.id} className="border-t border-rule">
        <button className="flex w-full cursor-pointer items-center gap-3 py-3 text-left hover:text-pine"
          aria-expanded={open} type="button" onClick={() => select(open ? undefined : round.id)}>
          <span className="min-w-0 grow">
            <span className="block text-xs text-ink-muted">{stamp.format(round.revealedAt)}</span>
            <strong className="break-all">{relay ? `第${round.number}区` : view?.series ? `第${round.number}戦` : round.exchange ? "交流戦" : `第${round.number}回`}　{round.title}</strong>
          </span>
          <span className="shrink-0 text-right font-bold tabular-nums text-pine">
            {round.exchange ? <Verdict outcome={round.exchange.outcome} /> : me ? `自分 ${me.rank}位 · ${me.score.toLocaleString()}点` :
              relay || view?.cup ? "有効記録 " + round.rows.length + "人" : `${round.total.toLocaleString()}打`}
          </span>
          <ChevronDown size={17} className={open ? "rotate-180" : ""} aria-hidden />
        </button>
        {open && <div className="mb-4" ref={sheet}>
          <Results result={round} relay={relay} cup={cup} past ranking={revision ? {
            viewport: ranking, expanded: expandedFor === revision,
            toggle: () => {
              // Some browsers restore the old scroll offset when the box shrinks again.
              // Start the list at the top both on screen and after a reconnect.
              if (ranking.current) ranking.current.scrollTop = 0;
              if (place.current) place.current.inside = 0;
              expand(expandedFor === revision ? undefined : revision);
            },
          } : undefined} />
        </div>}
      </div>;
    })}
    {status === "loading" && <p role="status">履歴を読み込み中…</p>}
    {status === "error" && <p className="text-shu" role="alert">履歴を読み込めませんでした。</p>}
    {(status === "error" || (data?.before && status === "done")) &&
      <button className="mt-2 cursor-pointer font-bold text-pine underline" type="button" onClick={() => {
        setStatus("loading");
        setPage({ before: data?.before });
      }}>{status === "error" ? "やり直す" : "さらに前の回を見る"}</button>}
  </div>;
}

export function History({ session, temporary, visible }: HistoryProps & { visible: boolean }) {
  const [open, setOpen] = useState(false);
  // Keep just the reader's place through a game or disconnect. Unmount
  // the rows (and abort their fetch) whenever results must be hidden.
  const [selected, setSelected] = useState<string>();
  const [expandedFor, expand] = useState<number>();
  const oldest = useRef<number>(undefined);
  const place = useRef<ReadingPlace>(undefined);
  function select(id?: string) {
    place.current = undefined;
    expand(undefined);
    setSelected(id);
  }
  useLayoutEffect(() => {
    if (!visible) return yieldToInput(place.current);
  }, [visible]);
  if (!visible) return null;
  const { result, historyRevision, view } = session.snapshot();
  return <section className="live-sheet mt-6" aria-label={view?.fixedRelay ? "固定題数リレーの履歴" : view?.series ? "3戦マッチの履歴" : view?.cup ? "打鍵杯の履歴" : view?.relay ? "打鍵リレーの履歴" : result?.exchange ? "交流戦の履歴" : "全体練習の履歴"}>
    <button type="button" className="flex w-full cursor-pointer items-center gap-2 px-5 py-4 text-sm font-bold hover:text-pine"
      aria-expanded={open} onClick={() => {
        setOpen(!open);
        select();
        oldest.current = undefined;
      }}>
      <HistoryIcon size={18} aria-hidden />
      {view?.fixedRelay ? "区間別の個人記録" : view?.series ? "各戦の個人得点表" : view?.cup ? "各回の個人得点表" : view?.relay ? "区間別の個人得点表" : temporary ? "このルームの履歴" : "全体練習の履歴"}
      <ChevronDown size={18} className={open ? "ml-auto rotate-180" : "ml-auto"} aria-hidden />
    </button>
    {open && <HistoryPage key={historyRevision} session={session} temporary={temporary}
      selected={selected} select={select} oldest={oldest} place={place} expandedFor={expandedFor} expand={expand} />}
  </section>;
}
