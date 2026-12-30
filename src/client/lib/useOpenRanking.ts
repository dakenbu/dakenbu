import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { getJstWeekKey } from "../../shared/scoring";
import { type ChallengeId, OPEN_WEEKLY_ENABLED } from "../../shared/challenges";
import type { OpenRankingResponse } from "../../shared/types";
import { api } from "./api";
import { useJstWeek } from "./useJstWeek";

// Each public course is mounted with its topic as the React key.
// One GET replaces both periods. A receipt only advances the known week.
export function useOpenRanking(topic: ChallengeId, online: boolean) {
  const local = useJstWeek(OPEN_WEEKLY_ENABLED);
  const [ranking, setRanking] = useState<OpenRankingResponse | null>(null);
  const [loading, setLoading] = useState(online);
  const [serverWeek, setServerWeek] = useState("");
  const latest = useRef(0);
  const refresh = useCallback(async (receiptWeek?: string) => {
    if (!online) return;
    if (receiptWeek) setServerWeek(week => week > receiptWeek ? week : receiptWeek);
    const id = ++latest.current;
    setLoading(true);
    setRanking(null);
    try {
      const data = await api.getOpenRanking(topic);
      if (latest.current !== id) return;
      setServerWeek(week => week > data.weekKey ? week : data.weekKey);
      setRanking(data);
    } catch {
      // Keep the receipt. Show the retry action instead of empty standings.
    } finally {
      if (latest.current === id) setLoading(false);
    }
  }, [online, topic]);
  useLayoutEffect(() => {
    void refresh();
    return () => { latest.current++; };
  }, [refresh, local]);

  const now = OPEN_WEEKLY_ENABLED ? getJstWeekKey() : "";
  const week = now > serverWeek ? now : serverWeek;
  const visible = !OPEN_WEEKLY_ENABLED || ranking?.weekKey === week ? ranking : null;
  return {
    ranking: visible, loading, refresh, serverWeek,
    error: !visible && !loading ? "番付を取得できません。もう一度お試しください。" : null,
  };
}
