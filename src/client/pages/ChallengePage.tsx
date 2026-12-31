import { Timer } from "lucide-react";
import { useVisit } from "../lib/useVisit";
import { Suspense, type FormEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GAME_DURATION_SEC, OPEN_SESSION_MS, SCORE_RECOVERY_MS } from "../../shared/scoring";
import { firstAt } from "../../shared/typing-queue";
import type { InputMethod, OpenBest, OpenReceipt, OpenSubmission } from "../../shared/types";
import { completeWorldPlace, readWorld, refreshWorld, syncWorldPlace, worldFirst, worldPrefix } from "../lib/world";
import { ChallengeBoard, WorldMap, WorldProgress } from "../components/ChallengeBoard";
import { OpenRanking } from "../components/OpenRanking";
import { PhysicsFigure } from "../components/PhysicsFigure";
import { ResultImageShare } from "../components/ResultImageShare";
import { ScoreResult } from "../components/ScoreResult";
import { TypingGame, type TypingRunSummary } from "../components/TypingGame";
import { Wordmark } from "../components/Wordmark";
import { usePersonalMethod } from "../components/PracticeMethod";
import { copyRank, methodName, registrationLimit, weekLabel } from "../lib/open-result";
import { useOpenRanking } from "../lib/useOpenRanking";
import { randomRequestId } from "../lib/request-id";
import { ApiError, api, canRetryScore } from "../lib/api";
import { canAnnounceNickname, CHALLENGES, CHALLENGE_IDS, challengeNumber, type ChallengeId, OPEN_NOTICE_LIMIT, OPEN_WEEKLY_ENABLED } from "../lib/challenges";
import { CopyResult } from "../components/CopyResult";
import { CHALLENGE_REVISIONS, CHALLENGE_WORDS } from "../lib/physics-words";
import { practiceResult, resultText, type PracticeResult } from "../lib/practice";
import { Link } from "../lib/router";
import { officialXAccount } from "../lib/site";
import { RecordingResult } from "../recording/Recording";
import { useRecording } from "../recording/useRecording";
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
          <p>{OPEN_WEEKLY_ENABLED ? "週間・歴代いずれかの番付" : "歴代番付"}で上位{OPEN_NOTICE_LIMIT}件に入ると、公式X（@{account}）にもニックネームと得点を掲載することがあります。</p>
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

function Best({ label, best }: { label: string; best: OpenBest }) {
  return <div className="flex flex-wrap justify-between gap-x-3">
    <dt>{label}の自己ベスト</dt>
    <dd className="font-bold">{best.score.toLocaleString("ja-JP")} pt（{methodName[best.method]}） {best.rank}位</dd>
  </div>;
}

interface Attempt {
  method: InputMethod;
  sessionId?: string;
  expiresAt?: number;
  reason?: string;
}

const deadlineMessage = "登録の有効期限が切れました。もう一度プレイしてください。";

export default function ChallengePage({ topic, standaloneIcon }: ChallengeProps) {
  const challenge = CHALLENGES[topic];
  const online = !standaloneIcon;
  const visit = useVisit(online ? topic : null);
  const choice = usePersonalMethod(online);
  const board = useOpenRanking(topic, online);

  const [playing, setPlaying] = useState(false);
  const [result, setResult] = useState<PracticeResult | null>(null);
  const [lastSummary, setLastSummary] = useState<TypingRunSummary | null>(null);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<OpenReceipt | null>(null);
  const [nickname, setNickname] = useState(() => (online ? readStorage(STORAGE_NICKNAME_KEY) : ""));
  const [boardOnly, setBoardOnly] = useState(false);
  const [myPlayerToken, setMyPlayerToken] = useState(() => (online ? readStorage(STORAGE_TOKEN_KEY) : ""));
  const [myPlayerId, setMyPlayerId] = useState<string | null>(() => {
    if (!online) return null;
    const saved = readStorage(STORAGE_PLAYER_ID_KEY);
    return saved || null;
  });
  const [pending, setPending] = useState<OpenSubmission | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const sending = useRef<OpenSubmission | null>(null);
  // An exact retry may still recover a saved score after the first deadline.
  // Leave an in-flight request alone until it answers or times out.
  const limit = result && registrationLimit(result.result);
  const deadline = result && !limit && !submitting && !submitted && attempt?.expiresAt !== undefined
    ? attempt.expiresAt + (pending ? SCORE_RECOVERY_MS : 0) : undefined;
  const expire = useCallback(() => {
    if (sending.current) return;
    const reason = pending ? "この回の登録結果はこれ以上確認できません。" : deadlineMessage;
    setAttempt(current => current && { method: current.method, reason });
    setPending(null);
  }, [pending]);
  useEffect(() => {
    if (deadline === undefined) return;
    let timer: number;
    const check = () => {
      window.clearTimeout(timer);
      const left = deadline - Date.now();
      if (left < 0) expire();
      else timer = window.setTimeout(check, Math.min(left + 1, OPEN_SESSION_MS + SCORE_RECOVERY_MS + 1));
    };
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
    };
  }, [deadline, expire]);
  const [rankingScope, setRankingScope] = useState<"weekly" | "all">(OPEN_WEEKLY_ENABLED ? "weekly" : "all");

  const [record, setRecord] = useState(() => topic === "world" ? readWorld(CHALLENGE_WORDS.world) : null);
  const currentRecord = useRef(record);
  const resultFigure = useRef<SVGSVGElement>(null);
  const places = record?.completed;
  const [first, setFirst] = useState(() => places ? worldFirst(CHALLENGE_WORDS.world, places) : 0);
  const completePlace = useCallback(({ display }: { display: string }) => {
    if (!currentRecord.current) return;
    currentRecord.current = completeWorldPlace(currentRecord.current, display);
    setRecord(currentRecord.current);
  }, []);
  useEffect(() => {
    if (topic !== "world") return;
    const names = new Set(CHALLENGE_WORDS.world.map(word => word.display));
    function refresh() {
      if (!currentRecord.current) return;
      currentRecord.current = refreshWorld(CHALLENGE_WORDS.world, currentRecord.current);
      setRecord(currentRecord.current);
    }
    function sync({ key, newValue }: StorageEvent) {
      if (key === null) return refresh();
      if (!currentRecord.current || !key.startsWith(worldPrefix)) return;
      const name = key.slice(worldPrefix.length);
      if (!names.has(name)) return;
      if (newValue !== "1") return refresh();
      currentRecord.current = syncWorldPlace(currentRecord.current, name);
      setRecord(currentRecord.current);
    }
    window.addEventListener("storage", sync);
    refresh(); // Include writes between the initial read and subscription.
    window.addEventListener("pageshow", refresh);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener("pageshow", refresh);
    };
  }, [topic]);
  // Another tab may have finished our planned first prompt while we were idle.
  useEffect(() => {
    const bank = CHALLENGE_WORDS.world;
    if (!playing && !result && places && places.size < bank.length && places.has(bank[first].display)) {
      setFirst(worldFirst(bank, places));
    }
  }, [first, places, playing, result]);
  const words = useMemo(() => firstAt(CHALLENGE_WORDS[topic], first), [topic, first]);
  const recording = useRecording(online && (topic === "quantum" || topic === "physics"), `${topic}:${first}:${choice?.method}`);

  useLayoutEffect(() => {
    function suspend() {
      if (!sending.current) return;
      setPending(sending.current);
      sending.current = null;
      setSubmitting(false);
      setSubmitError("登録を確認できませんでした。同じ内容で再送できます。");
    }
    function restorePlayer(event: PageTransitionEvent) {
      if (!event.persisted || !online) return;
      // A newer document may have registered the first score in this tab.
      // Leave the frozen payload and any edited form untouched.
      const token = readStorage(STORAGE_TOKEN_KEY);
      if (token) {
        setMyPlayerToken(token);
        setMyPlayerId(readStorage(STORAGE_PLAYER_ID_KEY) || null);
        if (!result) setNickname(readStorage(STORAGE_NICKNAME_KEY));
      }
    }
    window.addEventListener("pageshow", restorePlayer);
    window.addEventListener("pagehide", suspend);
    return () => {
      window.removeEventListener("pageshow", restorePlayer);
      window.removeEventListener("pagehide", suspend);
      sending.current = null;
    };
  }, [online, result]);

  useEffect(() => {
    document.title = challenge.title + " | 打鍵部";
    window.scrollTo(0, 0);
  }, [challenge]);

  function clearAttempt() {
    setStartError(null);
    setAttempt(null);
  }

  async function start(method: InputMethod, stillStarting: () => boolean) {
    clearAttempt();
    try {
      const session = await api.startOpenSession(topic, {
        method, revision: CHALLENGE_REVISIONS[topic][method], firstWordId: words[0].id,
      });
      if (!stillStarting()) return;
      setAttempt({ method, sessionId: session.sessionId, expiresAt: session.startedAt + OPEN_SESSION_MS });
      return session.seed;
    } catch (err) {
      if (!stillStarting()) return;
      if (err instanceof ApiError && err.code === "revision_mismatch") {
        setStartError("お題が更新されました。ページを再読み込みしてください。");
        throw err;
      }
      setAttempt({ method, reason: "開始を確認できなかったため、今回は番付に登録できません。" });
    }
  }

  const handleComplete = useCallback((summary: TypingRunSummary) => {
    visit("finish");
    setLastSummary(summary);
    setPending(null);
    setSubmitted(null);
    setSubmitError(null);
    setResult(practiceResult(summary));
  }, [visit]);

  const handleRegisterScore = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!online || !lastSummary || !attempt?.sessionId || sending.current || submitted) return;
    if (deadline !== undefined && Date.now() > deadline) {
      expire();
      return;
    }
    const trimmed = nickname.trim();
    if (!trimmed) {
      setSubmitError("ニックネームを入力してください");
      return;
    }

    const shareOnX = !!officialXAccount() && !boardOnly && canAnnounceNickname(trimmed);
    // If confirmation is lost, keep the original name and publication
    // choice with the same submission key until the player retries.
    const payload = pending ?? {
      nickname: trimmed, shareOnX, shareWeeklyOnX: shareOnX && OPEN_WEEKLY_ENABLED,
      playerToken: myPlayerToken || undefined,
      sessionId: attempt.sessionId, method: attempt.method, submissionId: randomRequestId(),
      durationMs: lastSummary.durationMs, correctKeys: lastSummary.correctKeys,
      missKeys: lastSummary.missKeys, completedWords: lastSummary.completedWords, wordLogs: lastSummary.wordLogs,
    };
    // Each send has a distinct identity, even a retry of the same payload.
    const request = { ...payload };
    sending.current = request;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await api.submitOpenScore(topic, request);
      if (request !== sending.current) return;
      setPending(null);
      writeStorage(STORAGE_NICKNAME_KEY, res.nickname);
      writeStorage(STORAGE_TOKEN_KEY, res.playerToken);
      writeStorage(STORAGE_PLAYER_ID_KEY, res.playerId);
      setNickname(res.nickname);
      setMyPlayerToken(res.playerToken);
      setMyPlayerId(res.playerId);
      setSubmitted(res);
      void board.refresh(res.result.serverWeekKey);
    } catch (err) {
      if (request !== sending.current) return;
      if (err instanceof ApiError && !canRetryScore(err) && err.code !== "response_unreadable") {
        setPending(null);
        if (["result_unavailable", "revision_mismatch", "session_expired"].includes(err.code ?? "")) {
          setAttempt({ method: attempt.method, reason: err.message });
        } else {
          setSubmitError(err.message);
        }
      } else {
        setPending(payload);
        setSubmitError(err instanceof ApiError && err.status === 429
          ? "少し待ってから同じ内容で再送してください。" : "登録を確認できませんでした。同じ内容で再送できます。");
      }
    } finally {
      if (sending.current === request) {
        sending.current = null;
        setSubmitting(false);
      }
    }
  };

  const changeFirst = () => {
    if (places) {
      setFirst(worldFirst(CHALLENGE_WORDS.world, places));
      return;
    }
    const step = 1 + Math.floor(Math.random() * (words.length - 1));
    setFirst((first + step) % words.length);
  };

  const retry = () => {
    recording?.actions.discard();
    changeFirst();
    setResult(null);
    setLastSummary(null);
    sending.current = null;
    setAttempt(null);
    setPending(null);
    setSubmitted(null);
    setSubmitError(null);
    window.scrollTo(0, 0);
  };

  // A v2 receipt has ranks only on its two best rows. Keep the attempt's
  // local scorecard intact and render its confirmed bests separately.
  const displayResult = result?.result ?? null;
  const shareText = () => displayResult ? resultText(challenge.title, displayResult, GAME_DURATION_SEC, {
    path: online ? challenge.path : "/",
    method: attempt ? methodName[attempt.method] : undefined,
    ...(OPEN_WEEKLY_ENABLED ? {
      weeklyRank: copyRank(submitted, board.serverWeek),
      week: submitted ? weekLabel(submitted.result.weekKey) : undefined,
    } : {
      allTimeRank: submitted?.allTimeBest.isThisScore ? submitted.allTimeBest.rank : undefined,
    }),
  }) : "";
  const reason = attempt?.reason ?? limit;

  const rankingPanel =
    online && result && displayResult ? (
      submitted ? (
        <div className="open-register-done" role="status">
          <div className="font-bold text-[#114D37]">
            公開番付に登録しました（{submitted.nickname}）
          </div>
          <dl className="mt-2 space-y-1 text-sm text-pine">
            {OPEN_WEEKLY_ENABLED && <Best label={weekLabel(submitted.result.weekKey)} best={submitted.weeklyBest} />}
            <Best label="歴代" best={submitted.allTimeBest} />
          </dl>
          <p className="mt-2 text-xs text-ink-muted">順位は登録を確認した時点のものです。</p>
          {submitted.result.isPersonalBest && <p className="mt-1 text-sm font-bold text-pine">
            {submitted.result.personalBestDiff === null ? "初記録" : `自己ベスト更新 ＋${submitted.result.personalBestDiff} pt`}
          </p>}
        </div>
      ) : reason ? (
        <p className="open-register-box text-sm" role="alert">{reason}</p>
      ) : attempt?.sessionId ? (
        <form className="open-register-box" onSubmit={(e) => void handleRegisterScore(e)}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <label htmlFor="open-nickname-input" className="text-xs font-bold text-[#202622]">
              公開番付に登録する
            </label>
            <span className="text-[0.8125rem] text-ink-muted">ログイン不要・任意</span>
          </div>
          <p className="mt-1 text-xs text-ink-muted">
            登録はスタートの受付から6分以内です。
            {pending && "登録済みの記録は、スタートの受付から66分以内なら再送で確認できます。"}
          </p>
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
            <div className="mt-2 text-xs leading-relaxed">
              <p>記録票を閉じても、成立した登録は取り消されません。確認前に閉じると、次の登録は別の参加者として扱われることがあります。</p>
              <button type="button" className="min-h-11 underline" onClick={retry}>再送せずに記録票を閉じる</button>
            </div>
          )}
          {submitError && (
            <p className="mt-2 text-xs font-medium text-[#B83B2A]" role="alert">
              {submitError}
            </p>
          )}
        </form>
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
              公開タイピング <span>{challengeNumber(topic)}</span>
            </p>
            {(result || playing) && <h1 className={playing ? "sr-only" : "topic-title"}>{title}</h1>}
            <p className="topic-intro">{challenge.intro}</p>
          </div>
          <PhysicsFigure topic={topic} svgRef={resultFigure} />
        </div>
        <Suspense fallback={<p role="status">地図を読み込み中…</p>}>
          <WorldProgress value={record}>
            {result && displayResult ? (
              <div className="challenge-result">
                {record && <WorldMap {...record} svgRef={resultFigure} />}
                <ScoreResult
                  result={displayResult}
                  maxCombo={result.maxCombo}
                  missKeyCounts={result.missKeyCounts}
                  completedHints={result.completedHints}
                  packTitle={challenge.title}
                  scoreLabel={attempt ? `今回の記録（${methodName[attempt.method]}）` : undefined}
                  isDemo
                  rankingPanel={<>{rankingPanel}<RecordingResult recording={recording} /></>}
                  notesTitle={challenge.notesTitle ?? "今回打った用語メモ"}
                  practiceAction={
                    <CopyResult inScorecard text={shareText} online={online} imageShare={attempt && (
                      <ResultImageShare topic={topic} method={attempt.method} result={displayResult}
                        maxCombo={result.maxCombo} record={record} figure={resultFigure} />
                    )} />
                  }
                  onRetry={submitting || pending ? undefined : retry}
                />
              </div>
            ) : (!online || choice) && <>
              {startError && <p className="mb-2 text-center text-sm text-shu" role="alert">{startError}</p>}
              {playing && attempt?.reason && <p className="mb-2 text-center text-sm text-shu" role="status">{attempt.reason}</p>}
              <TypingGame
                board={ChallengeBoard}
                recording={recording}
                packTitle={title}
                words={words}
                openChallenge={choice && { choice, start: stillStarting => start(choice.method, stillStarting) }}
                onDiscardRun={clearAttempt}
                onAbort={online || places ? changeFirst : undefined}
                onFocusModeChange={setPlaying}
                onPlayingChange={active => { if (active) visit("start"); }}
                onWordComplete={places ? completePlace : undefined}
                onComplete={handleComplete}
              />
            </>}
          </WorldProgress>
        </Suspense>
        {places && !playing && <p className="mt-2 text-center text-xs text-ink-muted">
          地図は概略です。出典 Natural Earth / <a className="underline" href="/world-atlas-license.txt">world-atlas</a>
        </p>}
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
              ranking={board.ranking}
              loading={board.loading}
              error={board.error}
              myPlayerId={myPlayerId}
              scope={rankingScope}
              onScopeChange={setRankingScope}
              onRetryFetch={() => void board.refresh()}
            />
          )}
        </div>
      </main>
    </div>
  );
}
