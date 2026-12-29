import type { CupRound } from "../../shared/cup";
import type { CupRow, CupStanding } from "../../shared/tournament/cup";
import type { TournamentView } from "../../shared/tournament/live";
import { CupBracket, CupPlaces, previousVerdict } from "../live/cup-bracket";
import { CupScores } from "../live/CupScores";
import "../live/cup.css";
import { buttons, formatJst, Key } from "./parts";

const label = { missing: "未提出", empty: "正打なし", withdrawn: "棄権", bye: "不戦", declined: "辞退" };

function Scores({ rounds, players = [], self }: { rounds: CupRound[]; players?: CupRow[]; self?: number }) {
  const sheets = rounds.flatMap(round => {
    const rows = players.filter(p => p.round === round.number);
    return rows.length ? [{ round, rows }] : [];
  });
  if (!sheets.length) return null;
  return (
    <section className="mt-4">
      <h3 className="text-base font-bold">各回の個人得点表</h3>
      {sheets.map(({ round, rows }) => (
        <details className="border-b border-rule" key={round.number}>
          <summary className="cursor-pointer py-3 font-bold">第{round.number}回の個人得点</summary>
          <ol className="divide-y divide-rule">
            {rows.map((p) => (
              <li
                key={p.number}
                data-own={p.number === self}
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2"
              >
                <span>
                  <span className="mr-3 font-mono">{p.number}</span>
                  <bdi>{p.name}</bdi>
                  {p.number === self && "（自分）"}
                </span>
                {p.status === "accepted" ? (
                  <strong>{p.score.toLocaleString("ja-JP")} 点</strong>
                ) : (
                  <span className="text-ink-muted">{label[p.status]}</span>
                )}
              </li>
            ))}
          </ol>
          <CupScores round={round} rows={rows.filter(p => p.status === "accepted")} />
        </details>
      ))}
    </section>
  );
}

export function CupResults({
  result,
  individualsOnly,
  self,
}: {
  result: CupStanding;
  individualsOnly?: boolean;
  self?: number;
}) {
  const me = result.players?.find((p) => p.number === self)?.name;
  const cup = { size: result.size, rounds: result.rounds, ranks: result.ranks, me };
  return (
    <div className="cup-board">
      {!individualsOnly && (
        <>
          <CupPlaces cup={cup} embedded />
          <CupBracket cup={cup} />
        </>
      )}
      <Scores rounds={result.rounds} players={result.players} self={self} />
    </div>
  );
}

export function CupLive({ view, rowsOnly }: { view: TournamentView; rowsOnly?: boolean }) {
  const cup = view.cup;
  if (!cup?.current || view.phase === "lobby" || view.phase === "published") return null;
  const { size, rounds, current, me } = cup;
  const { number, replyBy } = current;
  return (
    <div className="cup-board">
      {!rowsOnly && (
        <>
          <p role="status" className="text-lg font-bold">
            打鍵杯　第{number}回 ／ 全{Math.log2(cup.size)}回
          </p>
          {replyBy && (
            <p className="mt-1">
              {cup.current.replyClosed
                ? "返答を締め切りました。"
                : "返答の締切は" + formatJst(replyBy) + "（日本時間）です。全員の返答と参加者の準備がそろえば早めに始められます。"}{" "}
              空席は詰めません。
            </p>
          )}
          <CupBracket key={number} cup={{ size, rounds, current, me }} />
        </>
      )}
      <Scores rounds={cup.rounds} players={cup.players} self={view.roster.findIndex((p) => p.self) + 1} />
    </div>
  );
}

export function CupReply({
  view,
  busy,
  prepare,
  decline,
}: {
  view: TournamentView;
  busy: boolean;
  prepare: () => void;
  decline: () => void;
}) {
  const cup = view.cup;
  if (!cup?.me || !cup.current) return null;
  const { slots, answers, replyClosed } = cup.current;
  const index = slots.indexOf(cup.me);
  const opponent = slots[index ^ 1];
  const answer = answers?.[index];
  if (index < 0 || answer === "declined")
    return <p role="status">この先の出場はありません。対戦表と最終順位を確認できます。</p>;
  if (view.phase === "playing") return opponent ? null : <p>今回は不戦です。次の発表をお待ちください。</p>;
  if (!answers) return null;
  const previous = previousVerdict(cup.rounds.at(-1), cup.me);
  const solo = !opponent || answers[index ^ 1] === "declined";
  return (
    <div className="space-y-2">
      {previous && <p>前の回　{previous}</p>}
      <p className="font-bold text-pine">
        {solo ? (
          "次の相手は空席です。不戦でも準備が必要です。"
        ) : (
          <>
            次の相手　<bdi>{opponent}</bdi>
          </>
        )}
      </p>
      {answer === "ready" ? (
        <p role="status">準備OK　合図までこの画面で接続を保ってください。</p>
      ) : replyClosed ? (
        <p>参加の返答は済んでいます。運営者が「第{cup.current.number}回を始める」を押す前にもう一度準備し、合図まで接続を保ってください。</p>
      ) : (
        <p>締切前に「次も参加する」を押して準備し、合図まで接続を保ってください。辞退も締切前に限ります。</p>
      )}
      {(!replyClosed || answer !== "ready") && (
        <div className={buttons}>
          {answer !== "ready" && (
            <Key primary disabled={busy} onClick={prepare}>
              {replyClosed ? "もう一度準備する" : "次も参加する"}
            </Key>
          )}
          {!replyClosed && <Key disabled={busy} onClick={decline}>辞退する</Key>}
        </div>
      )}
    </div>
  );
}
