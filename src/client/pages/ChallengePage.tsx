import { Timer } from "lucide-react";
import { useVisit } from "../lib/useVisit";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GAME_DURATION_SEC } from "../../shared/scoring";
import type { OpenRankingResponse, OpenScoreSubmitResponse } from "../../shared/types";
import { ChallengeBoard } from "../components/ChallengeBoard";
import { OpenRanking } from "../components/OpenRanking";
import { PhysicsFigure } from "../components/PhysicsFigure";
import { ScoreResult } from "../components/ScoreResult";
import { TypingGame, type TypingRunSummary } from "../components/TypingGame";
import { Wordmark } from "../components/Wordmark";
import { useJstWeek } from "../lib/useJstWeek";
import { randomRequestId } from "../lib/request-id";
import { ApiError, api, canRetryScore } from "../lib/api";
import { canAnnounceNickname, CHALLENGES, CHALLENGE_IDS, challengeNumber, type ChallengeId, OPEN_NOTICE_LIMIT } from "../lib/challenges";
import { CopyResult } from "../components/CopyResult";
import { CHALLENGE_WORDS } from "../lib/physics-words";
import { isCurrentWeek, practiceResult, resultText, scoreWeekLabel, type PracticeResult } from "../lib/practice";
import { Link } from "../lib/router";
import { officialXAccount } from "../lib/site";
import "./challenges.css";

const STORAGE_NICKNAME_KEY = "dakenbu_open_nickname";
const STORAGE_TOKEN_KEY = "dakenbu_open_player_token";
const STORAGE_PLAYER_ID_KEY = "dakenbu_open_player_id";

function readStorage(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

interface ChallengeProps {
  topic: ChallengeId;
  // In the portable preview, all courses are embedded in the same HTML file.
  standaloneIcon?: string;
}

interface NoticeProps {
  nickname: string;
  disabled: boolean;
  boardOnly: boolean;
  onBoardOnlyChange: (checked: boolean) => void;
}

export function RegistrationNotice({ nickname, disabled, boardOnly, onBoardOnlyChange }: NoticeProps) {
  const account = officialXAccount();
  const eligible = !nickname.trim() || canAnnounceNickname(nickname.trim());
  return (
    <div id="open-registration-notice" className="mt-2 text-xs leading-relaxed text-[#58605A]">
      <p>ニックネーム、記録、入力方式をこのページの番付に公開します。</p>
      {account && (
        <>
          <p>週間・歴代いずれかの番付で上位{OPEN_NOTICE_LIMIT}件に入ると、公式X（@{account}）にもニックネームと得点を掲載することがあります。</p>
          <label className="mt-1.5 flex min-h-11 cursor-pointer items-center gap-2 font-medium text-ink has-disabled:cursor-default">
            <input name="boardOnly" type="checkbox" disabled={disabled} checked={boardOnly}
              onChange={e => onBoardOnlyChange(e.target.checked)} className="size-4 shrink-0 accent-[#176448]" />
            このページの番付だけに掲載する
          </label>
          {!eligible && <p className="mt-1" role="status">このニックネームの場合は、番付だけに掲載します。</p>}
        </>
      )}
    </div>
  );
}

export default function ChallengePage({ topic, standaloneIcon }: ChallengeProps) {
  const challenge = CHALLENGES[topic];
  const online = !standaloneIcon;
  const visit = useVisit(online ? topic : null);

  const [playing, setPlaying] = useState(false);
  const [result, setResult] = useState<PracticeResult | null>(null);
  const [lastSummary, setLastSummary] = useState<TypingRunSummary | null>(null);
  const [completedSessionId, setCompletedSessionId] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<OpenScoreSubmitResponse | null>(null);
  const [nickname, setNickname] = useState(() => (online ? readStorage(STORAGE_NICKNAME_KEY) : ""));
  const [boardOnly, setBoardOnly] = useState(false);
  const [myPlayerToken, setMyPlayerToken] = useState(() => (online ? readStorage(STORAGE_TOKEN_KEY) : ""));
  const [myPlayerId, setMyPlayerId] = useState<string | null>(() => {
    if (!online) return null;
    const saved = readStorage(STORAGE_PLAYER_ID_KEY);
    return saved || null;
  });
  const [pending, setPending] = useState<Parameters<typeof api.submitOpenScore>[1] | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [completedSessionError, setCompletedSessionError] = useState<string | null>(null);

  const [ranking, setRanking] = useState<OpenRankingResponse | null>(null);
  const [rankingLoading, setRankingLoading] = useState(online);
  const [rankingError, setRankingError] = useState<string | null>(null);
  const [rankingScope, setRankingScope] = useState<"weekly" | "all">("weekly");

  const sessionIdRef = useRef<string | null>(null);
  const sessionErrorRef = useRef<string | null>(null);
  const [first, setFirst] = useState(0);
  const words = useMemo(() => {
    const pack = CHALLENGE_WORDS[topic];
    return [...pack.slice(first), ...pack.slice(0, first)];
  }, [topic, first]);

  const week = useJstWeek();
  const waitingForWeek = rankingScope === "weekly" && ranking &&
    !isCurrentWeek(ranking.weekKey, submitted?.result.serverWeekKey);
  const rankingRequest = useRef(0);
  const loadRanking = useCallback(async () => {
    if (!online) return;
    const request = ++rankingRequest.current;
    setRankingLoading(true);
    setRankingError(null);
    try {
      const data = await api.getOpenRanking(topic);
      if (request === rankingRequest.current) setRanking(data);
    } catch {
      if (request === rankingRequest.current) setRankingError("公開番付の読み込みに失敗しました。");
    } finally {
      if (request === rankingRequest.current) setRankingLoading(false);
    }
  }, [online, topic]);

  useEffect(() => {
    document.title = challenge.title + " | 打鍵部";
    window.scrollTo(0, 0);
  }, [challenge]);

  useEffect(() => {
    setRanking(null);
    void loadRanking();
    return () => { rankingRequest.current++; };
  }, [loadRanking, week]);

  const handleStartSession = useCallback(async () => {
    sessionIdRef.current = null;
    sessionErrorRef.current = null;
    if (!online) return;
    try {
      const res = await api.startOpenSession(topic);
      sessionIdRef.current = res.sessionId;
    } catch (err) {
      // Never block frictionless play if the session endpoint is temporarily unreachable.
      sessionIdRef.current = null;
      sessionErrorRef.current =
        err instanceof ApiError ? err.message : "サーバーに接続できませんでした";
    }
  }, [online, topic]);

  const handleComplete = useCallback((summary: TypingRunSummary) => {
    visit("finish");
    setLastSummary(summary);
    setCompletedSessionId(sessionIdRef.current);
    setCompletedSessionError(sessionErrorRef.current);
    sessionIdRef.current = null;
    sessionErrorRef.current = null;
    setPending(null);
    setSubmitted(null);
    setSubmitError(null);
    setResult(practiceResult(summary));
  }, [visit]);

  const handleRegisterScore = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!online || !lastSummary || !completedSessionId || submitting || submitted) return;
    const trimmed = nickname.trim();
    if (!trimmed) {
      setSubmitError("ニックネームを入力してください");
      return;
    }

    const shareOnX = !!officialXAccount() && !boardOnly && canAnnounceNickname(trimmed);
    // If confirmation is lost, keep the original name and publication
    // choice with the same submission key until the player retries.
    const payload = pending ?? {
      nickname: trimmed, shareOnX, playerToken: myPlayerToken || undefined,
      sessionId: completedSessionId, submissionId: randomRequestId(),
      durationMs: lastSummary.durationMs, correctKeys: lastSummary.correctKeys,
      missKeys: lastSummary.missKeys, completedWords: lastSummary.completedWords, wordLogs: lastSummary.wordLogs,
    };
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await api.submitOpenScore(topic, payload);
      setPending(null);
      writeStorage(STORAGE_NICKNAME_KEY, res.nickname);
      writeStorage(STORAGE_TOKEN_KEY, res.playerToken);
      writeStorage(STORAGE_PLAYER_ID_KEY, res.playerId);
      setNickname(res.nickname);
      setMyPlayerToken(res.playerToken);
      setMyPlayerId(res.playerId);
      setSubmitted(res);
      // An older request must not replace the just-saved leaderboard. A
      // recovered receipt still describes its original week after midnight.
      if (isCurrentWeek(res.ranking.weekKey, res.result.serverWeekKey)) {
        rankingRequest.current++;
        setRanking(res.ranking);
        setRankingLoading(false);
        setRankingError(null);
      } else {
        setRanking(null);
        void loadRanking();
      }
    } catch (err) {
      if (err instanceof ApiError && !canRetryScore(err)) {
        setPending(null);
        setSubmitError(err.message);
      } else {
        setPending(payload);
        setSubmitError(err instanceof ApiError ? err.message : "登録を確認できませんでした。同じ内容で再送できます。");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const retry = () => {
    const step = 1 + Math.floor(Math.random() * (words.length - 1));
    setFirst((first + step) % words.length);
    setResult(null);
    setLastSummary(null);
    setCompletedSessionId(null);
    setCompletedSessionError(null);
    setPending(null);
    setSubmitted(null);
    setSubmitError(null);
    window.scrollTo(0, 0);
  };

  const displayResult = submitted?.result ?? result?.result ?? null;
  const shareText = displayResult
    ? resultText(challenge.title, displayResult, GAME_DURATION_SEC, {
        path: online ? challenge.path : "/",
        weeklyRank: submitted?.result.weeklyRank,
      })
    : "";

  const rankingPanel =
    online && result && displayResult ? (
      submitted ? (
        <div className="open-register-done" role="status">
          <div className="font-bold text-[#114D37]">
            公開番付に登録しました（{submitted.nickname}）
          </div>
          <div className="mt-1 font-mono text-xs text-[#176448]">
            {scoreWeekLabel(submitted.result)} {submitted.result.weeklyRank}位 / {submitted.ranking.weeklyTotalPlayers}人 · 歴代{" "}
            {submitted.result.allTimeRank}位 / {submitted.ranking.allTimeTotalPlayers}人
          </div>
        </div>
      ) : displayResult.score > 0 && completedSessionId ? (
        <form className="open-register-box" onSubmit={(e) => void handleRegisterScore(e)}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <label htmlFor="open-nickname-input" className="text-xs font-bold text-[#202622]">
              公開番付に登録する
            </label>
            <span className="text-[0.8125rem] text-ink-muted">ログイン不要・任意</span>
          </div>
          <RegistrationNotice nickname={nickname} disabled={submitting || !!pending} boardOnly={boardOnly} onBoardOnlyChange={setBoardOnly} />
          <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
            <input
              id="open-nickname-input"
              aria-describedby="open-registration-notice"
              type="text"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              maxLength={24}
              placeholder={`ニックネーム（例：${challenge.nickname ?? "打鍵猫"}）`}
              className="open-register-input"
              disabled={submitting || !!pending}
            />
            <button
              type="submit"
              disabled={submitting}
              className="btn-keycap min-h-11 shrink-0 px-5 py-2 text-sm font-bold"
            >
              {submitting ? "登録中…" : pending ? "同じ内容で再送" : "番付に登録"}
            </button>
          </div>
          {pending && !submitting && (
            <button type="button" className="mt-2 text-xs underline" onClick={retry}>再送せずに記録票を閉じる</button>
          )}
          {submitError && (
            <p className="mt-2 text-xs font-medium text-[#B83B2A]" role="alert">
              {submitError}
            </p>
          )}
        </form>
      ) : displayResult.score > 0 ? (
        <div className="open-register-box" role="alert">
          <div className="text-xs font-bold text-[#202622]">公開番付へ登録できませんでした</div>
          <p className="mt-1 text-xs text-[#58605A]">
            開始時のセッション取得に失敗したため、今回の記録は登録できません
            {completedSessionError ? `（${completedSessionError}）` : ""}。もう一度プレイしてお試しください。
          </p>
        </div>
      ) : null
    ) : null;

  const title = challenge.titleBreakAfter
    ? <>{challenge.titleBreakAfter}<wbr />{challenge.title.slice(challenge.titleBreakAfter.length)}</>
    : challenge.title;
  const brand = <Wordmark icon={standaloneIcon} />;
  return (
    <div className="challenge" data-topic={topic} data-playing={playing}>
      <header className="challenge-bar">
        <div className="challenge-width">
          {standaloneIcon ? (
            <span className="challenge-brand">{brand}</span>
          ) : (
            <Link className="challenge-brand" to="/" aria-label="打鍵部 トップへ">
              {brand}
            </Link>
          )}
          <nav aria-label="問題集の切り替え">
            {CHALLENGE_IDS.map((id) => {
              const info = CHALLENGES[id];
              const current = topic === id ? "page" : undefined;
              return standaloneIcon ? (
                <a key={id} href={`#${id}`} aria-current={current}>
                  {info.label}
                </a>
              ) : (
                <Link key={id} to={info.path} aria-current={current}>
                  {info.label}
                </Link>
              );
            })}
          </nav>
        </div>
      </header>
      <main className="challenge-width challenge-main">
        <div className="challenge-heading">
          <div className="topic-copy">
            <p className="topic-index">
              物理の特別問題 <span>{challengeNumber(topic)}</span>
            </p>
            {(result || playing) && <h1 className={playing ? "sr-only" : "topic-title"}>{title}</h1>}
            <p className="topic-intro">{challenge.intro}</p>
          </div>
          <PhysicsFigure topic={topic} />
        </div>
        {result && displayResult ? (
          <div className="challenge-result">
            <ScoreResult
              result={displayResult}
              maxCombo={result.maxCombo}
              missKeyCounts={result.missKeyCounts}
              completedHints={result.completedHints}
              packTitle={challenge.title}
              isDemo={!submitted}
              rankingPanel={rankingPanel}
              notesTitle={challenge.notesTitle ?? "今回打った用語メモ"}
              practiceAction={<CopyResult text={shareText} online={online} />}
              onRetry={submitting || pending ? undefined : retry}
            />
          </div>
        ) : (
          <TypingGame
            board={ChallengeBoard}
            packTitle={title}
            words={words}
            onStartSession={online ? handleStartSession : undefined}
            onFocusModeChange={setPlaying}
            onPlayingChange={active => { if (active) visit("start"); }}
            onComplete={handleComplete}
          />
        )}
        {/* Keep the scroll range when a player starts after reading the rankings. */}
        <div className={`challenge-extras${playing ? " invisible" : ""}`} inert={playing}>
          <div className="challenge-caption">
            <span>
              <Timer size={15} aria-hidden />
              {GAME_DURATION_SEC}秒
            </span>
            <span>全{words.length}問</span>
            <span>ログイン不要</span>
            <span className="caption-privacy">
              {online ? "完走後に公開番付へ任意登録できます" : "スコアは送信されません"}
            </span>
          </div>
          {online && (
            <OpenRanking
              title={challenge.label}
              ranking={waitingForWeek ? null : ranking}
              loading={rankingLoading}
              error={waitingForWeek ? "今週の番付はまだ取得できません。歴代ベストは表示できます。" : rankingError}
              myPlayerId={myPlayerId}
              scope={rankingScope}
              onScopeChange={setRankingScope}
              onRetryFetch={() => void loadRanking()}
            />
          )}
        </div>
      </main>
    </div>
  );
}
