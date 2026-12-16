import { Check, Copy, Timer } from "lucide-react";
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
import { ApiError, api } from "../lib/api";
import { canAnnounceNickname, CHALLENGES, type ChallengeId, OPEN_NOTICE_LIMIT } from "../lib/challenges";
import { copyToClipboard } from "../lib/clipboard";
import { CHALLENGE_WORDS } from "../lib/physics-words";
import { practiceResult, resultText, type PracticeResult } from "../lib/practice";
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

function CopyResult({ text, online }: { text: string; online: boolean }) {
  const [status, setStatus] = useState<"ready" | "copied" | "manual">("ready");
  const copied = status === "copied";
  return (
    <>
      {online && (
        <a
          href={`https://x.com/intent/tweet?text=${encodeURIComponent(text)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-keycap-light px-5 py-2.5 text-sm font-bold"
        >
          Xで共有
        </a>
      )}
      <button
        type="button"
        className="btn-keycap-light px-5 py-2.5 text-sm font-bold"
        onClick={async () => setStatus((await copyToClipboard(text)) ? "copied" : "manual")}
      >
        {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
        <span aria-live="polite">{copied ? "コピーしました" : "結果をコピー"}</span>
      </button>
      {status === "manual" && (
        <label className="w-full text-xs text-ink-muted">
          下の文章を選んでコピーしてください
          <textarea
            className="mt-2 block w-full rounded border border-rule bg-paper-white p-3 text-base"
            readOnly
            rows={4}
            value={text}
            onFocus={(e) => e.currentTarget.select()}
          />
        </label>
      )}
    </>
  );
}

interface ChallengeProps {
  topic: ChallengeId;
  // In the portable preview, both games are embedded in the same HTML file.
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
      <p>ニックネームと記録をこのページの番付に公開します。</p>
      {account && (
        <>
          <p>週間・歴代いずれかの番付で上位{OPEN_NOTICE_LIMIT}件に入ると、公式X（@{account}）にもニックネームと得点を掲載することがあります。</p>
          <label className="mt-1.5 flex items-center gap-2 font-medium text-[#202622]">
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

  const loadRanking = useCallback(async () => {
    if (!online) return;
    setRankingLoading(true);
    setRankingError(null);
    try {
      const data = await api.getOpenRanking(topic);
      setRanking(data);
    } catch {
      setRankingError("公開番付の読み込みに失敗しました。");
    } finally {
      setRankingLoading(false);
    }
  }, [online, topic]);

  useEffect(() => {
    document.title = challenge.title + " | 打鍵部";
    window.scrollTo(0, 0);
  }, [challenge]);

  useEffect(() => {
    if (!online) return;
    let active = true;
    setRankingLoading(true);
    setRankingError(null);
    void api
      .getOpenRanking(topic)
      .then((data) => {
        if (active) setRanking(data);
      })
      .catch(() => {
        if (active) setRankingError("公開番付の読み込みに失敗しました。");
      })
      .finally(() => {
        if (active) setRankingLoading(false);
      });
    return () => {
      active = false;
    };
  }, [online, topic]);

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

  const handlePlaying = useCallback((active: boolean) => {
    setPlaying(active);
    if (active) visit("start");
  }, [visit]);

  const handleComplete = useCallback((summary: TypingRunSummary) => {
    visit("finish");
    setLastSummary(summary);
    setCompletedSessionId(sessionIdRef.current);
    setCompletedSessionError(sessionErrorRef.current);
    sessionIdRef.current = null;
    sessionErrorRef.current = null;
    setSubmitted(null);
    setSubmitError(null);
    setResult(practiceResult(summary));
  }, [visit]);

  const handleRegisterScore = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!online || !lastSummary || !completedSessionId || submitting) return;
    const trimmed = nickname.trim();
    if (!trimmed) {
      setSubmitError("ニックネームを入力してください");
      return;
    }

    const shareOnX = !!officialXAccount() && !boardOnly && canAnnounceNickname(trimmed);
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await api.submitOpenScore(topic, {
        nickname: trimmed,
        shareOnX,
        playerToken: myPlayerToken || undefined,
        sessionId: completedSessionId,
        durationMs: Math.min(lastSummary.durationMs, GAME_DURATION_SEC * 1000 + 5_000),
        correctKeys: lastSummary.correctKeys,
        missKeys: lastSummary.missKeys,
        completedWords: lastSummary.completedWords,
        wordLogs: lastSummary.wordLogs,
      });

      writeStorage(STORAGE_NICKNAME_KEY, res.nickname);
      writeStorage(STORAGE_TOKEN_KEY, res.playerToken);
      writeStorage(STORAGE_PLAYER_ID_KEY, res.playerId);
      setNickname(res.nickname);
      setMyPlayerToken(res.playerToken);
      setMyPlayerId(res.playerId);
      setSubmitted(res);
      setRanking(res.ranking);
    } catch (err) {
      if (err instanceof ApiError) {
        setSubmitError(err.message);
      } else {
        setSubmitError("登録に失敗しました。通信状況を確認してください。");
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
            今週 {submitted.result.weeklyRank}位 / {submitted.ranking.weeklyTotalPlayers}人 · 歴代{" "}
            {submitted.result.allTimeRank}位 / {submitted.ranking.allTimeTotalPlayers}人
          </div>
        </div>
      ) : displayResult.score > 0 && completedSessionId ? (
        <form className="open-register-box" onSubmit={(e) => void handleRegisterScore(e)}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <label htmlFor="open-nickname-input" className="text-xs font-bold text-[#202622]">
              公開番付に登録する
            </label>
            <span className="text-[11px] text-[#7E857F]">ログイン不要・任意</span>
          </div>
          <RegistrationNotice nickname={nickname} disabled={submitting} boardOnly={boardOnly} onBoardOnlyChange={setBoardOnly} />
          <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
            <input
              id="open-nickname-input"
              aria-describedby="open-registration-notice"
              type="text"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              maxLength={24}
              placeholder={topic === "quantum" ? "ニックネーム（例：量子猫）" : "ニックネーム（例：摩擦ゼロ）"}
              className="open-register-input"
              disabled={submitting}
            />
            <button
              type="submit"
              disabled={submitting}
              className="btn-keycap shrink-0 px-5 py-2 text-xs font-bold"
            >
              {submitting ? "登録中…" : "番付に登録"}
            </button>
          </div>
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
            {(["quantum", "physics"] as const).map((id) => {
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
              物理の特別問題 <span>{topic === "quantum" ? "01" : "02"}</span>
            </p>
            <h1>
              {topic === "physics" ? (
                <>
                  物理学者なら
                  <wbr />
                  打てるタイピング
                </>
              ) : (
                challenge.title
              )}
            </h1>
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
              notesTitle={topic === "quantum" ? "今回打った用語メモ" : "今回打った物理あるある"}
              practiceAction={<CopyResult text={shareText} online={online} />}
              onRetry={retry}
            />
          </div>
        ) : (
          <TypingGame
            board={ChallengeBoard}
            packTitle={challenge.title}
            words={words}
            onStartSession={online ? handleStartSession : undefined}
            onPlayingChange={handlePlaying}
            onComplete={handleComplete}
          />
        )}
        {!playing && (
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
        )}
        {!playing && online && (
          <OpenRanking
            title={challenge.label}
            ranking={ranking}
            loading={rankingLoading}
            error={rankingError}
            myPlayerId={myPlayerId}
            scope={rankingScope}
            onScopeChange={setRankingScope}
            onRetryFetch={() => void loadRanking()}
          />
        )}
      </main>
    </div>
  );
}
