import { useEffect, useState } from "react";
import { getJstWeekKey } from "../../shared/scoring";

// A result can stay on screen over Monday midnight. An inactive tab may
// suspend its timer, so also check the clock when the page is restored.
export function useJstWeek(enabled = true) {
  const [week, setWeek] = useState(() => enabled ? getJstWeekKey() : "");
  useEffect(() => {
    if (!enabled) return;
    let timer: number;
    function check() {
      window.clearTimeout(timer);
      const now = new Date();
      setWeek(getJstWeekKey(now));
      const jst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
      const daysUntilMonday = 8 - (jst.getUTCDay() || 7);
      const start = jst.getTime();
      const next = jst.setUTCHours(daysUntilMonday * 24, 0, 0, 0);
      timer = window.setTimeout(check, next - start);
    }
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
    };
  }, [enabled]);
  return week;
}
