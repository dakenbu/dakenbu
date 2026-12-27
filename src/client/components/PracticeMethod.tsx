import { createContext, useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { openMethod, restorePersonalMethod, selectMethod, type InputMethod, type MethodChoice } from "../training/input-method";

export type PersonalMethod = MethodChoice & { select: (method: InputMethod) => void; restore?: () => void };

// The practice menu and all three activities remain in the same SPA
// subtree, so a choice also works during a visit with storage disabled.
export const PracticeChoice = createContext<PersonalMethod | undefined>(undefined);

// The Web demo, personal practice and public courses share this choice.
// The portable preview must never open or pin the preference.
export function usePersonalMethod(enabled = true): PersonalMethod | undefined {
  const shared = useContext(PracticeChoice);
  const [choice, setChoice] = useState<MethodChoice | undefined>(
    typeof document === "undefined" ? { method: "roman" } : undefined,
  );
  const [restored, setRestored] = useState(false);
  const opened = useRef(false);
  useLayoutEffect(() => {
    if (!enabled || shared) return;
    if (!opened.current) {
      opened.current = true;
      setChoice(openMethod("personal"));
    }
    function pageShown(e: PageTransitionEvent) {
      // Finish the selector's layout effects before the first click,
      // shortcut or direct retry after a history-cache restore.
      if (e.persisted) flushSync(() => setRestored(true));
    }
    window.addEventListener("pageshow", pageShown);
    return () => window.removeEventListener("pageshow", pageShown);
  }, [enabled, shared]);
  if (!enabled) return;
  if (shared) return shared;
  if (choice) return {
    ...choice, select: method => setChoice(selectMethod("personal", method)),
    // After back/forward navigation, defer reading this tab's current choice
    // until the selector or a direct retry is available. Leave active runs alone.
    restore: restored ? () => {
      setRestored(false);
      setChoice(restorePersonalMethod(choice));
    } : undefined,
  };
}

// A selector may still be restoring this tab in the same layout pass.
export function romanReady(choice: PersonalMethod | undefined) {
  return choice?.method === "roman" && !choice.restore;
}

export const kanaLabel = "かな入力（JIS）";
export const kanaRequirements = "日本語配列（JIS）のキーボードで、IMEをオフにして打ちます。";
const methods = [["roman", "英字・ローマ字"], ["kana", kanaLabel]] as const;

// The demo and overtime skip the selector on retry. Restore only the next
// round's method here. The completed result and its share text stay fixed.
export function RetryMethod({ choice, previous, unavailable }: {
  choice: PersonalMethod; previous: InputMethod; unavailable?: string;
}) {
  const [selecting, setSelecting] = useState(false);
  useLayoutEffect(() => choice.restore?.(), [choice.restore]);
  return <>
    {unavailable ? <p role="alert" className="w-full text-shu">{unavailable}</p>
      : choice.method !== previous && <p role="status" className="w-full">
      次は{choice.method === "kana" ? kanaLabel : "英字・ローマ字"}で打ちます。
    </p>}
    {(unavailable || choice.notice || selecting) && <PracticeMethod choice={{ ...choice, restore: undefined, select: method => {
      // Keep the buttons mounted after choosing so keyboard focus survives.
      setSelecting(!unavailable);
      choice.select(method);
    } }} />}
  </>;
}

export function PracticeMethod({ choice }: { choice: PersonalMethod }) {
  const id = useId();
  useLayoutEffect(() => choice.restore?.(), [choice.restore]);
  return <div className="practice-method text-[0.8125rem]">
    <div role="group" aria-label="入力方式" className="flex flex-wrap items-center gap-[4px] font-bold">
      {methods.map(([method, label]) => <button key={method} type="button" aria-pressed={choice.method === method}
        aria-describedby={choice.method === method && choice.notice ? id : undefined}
        className="min-h-[40px] cursor-pointer border-b-2 border-rule px-[8px] text-ink-muted pointer-coarse:min-h-[44px] max-[24rem]:px-[3px] hover:bg-pine-tint aria-pressed:border-pine aria-pressed:text-pine"
        onClick={e => {
          // Keep native keyboard focus. A mouse choice leaves Space free to start.
          if (e.detail > 0 && !e.currentTarget.matches(":focus-visible")) e.currentTarget.blur();
          choice.select(method);
        }}>{label}</button>)}
    </div>
    <p id={id} role="status" className="text-shu not-empty:mt-1">{choice.notice}</p>
  </div>;
}
