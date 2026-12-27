import type { InputMethod } from "../../shared/types";
export type { InputMethod };
export type MethodChoice = { method: InputMethod; notice?: string };

const personalKey = "dakenbu_training_method_v1";
const mayNeedToChoose = "再読み込みしたり、履歴から戻ったりすると、入力方式を選び直す必要があるかもしれません";
const tabOnly = "このタブでのみ入力方式を覚えました";

// Only an explicit personal visit uses the shared preference. A room may
// supply a confirmed participant ID, never a name or a credential.
type Owner = "personal" | { id: string };

function keyFor(owner: Owner) {
  if (owner === "personal") return personalKey;
  return owner.id?.trim() ? personalKey + ":" + owner.id : undefined;
}

function known(value: string | null) {
  return value === "kana" || value === "roman" ? value : undefined;
}

export function openMethod(owner: Owner): MethodChoice {
  const key = keyFor(owner);
  if (!key) return { method: "roman" };

  let method: InputMethod = "roman";
  let failed = false;
  try {
    const stored = known(window.sessionStorage.getItem(key));
    if (stored) return { method: stored };
  } catch { failed = true; }

  if (owner === "personal") {
    try {
      method = known(window.localStorage.getItem(key)) ?? "roman";
      // Pin even the initial default, but never overwrite an unreadable choice.
      if (!failed) window.sessionStorage.setItem(key, method);
    } catch { failed = true; }
  }
  return failed ? { method, notice: mayNeedToChoose } : { method };
}

// A cached page already has a choice. Only this tab can change its next round.
export function restorePersonalMethod(current: MethodChoice): MethodChoice {
  try {
    const method = known(window.sessionStorage.getItem(personalKey));
    return method ? { method } : current;
  } catch {
    return { method: current.method, notice: mayNeedToChoose };
  }
}

// Only an explicit choice (including a re-selection) changes the browser default.
export function selectMethod(owner: Owner, method: InputMethod): MethodChoice {
  const key = keyFor(owner);
  const choice: MethodChoice = { method };
  if (!key) return choice;

  try {
    window.sessionStorage.setItem(key, method);
  } catch {
    choice.notice = mayNeedToChoose;
    try { window.sessionStorage.removeItem(key); } catch { /* The old choice may remain. */ }
  }
  if (owner === "personal") {
    try {
      window.localStorage.setItem(key, method);
    } catch {
      choice.notice ??= tabOnly;
    }
  }
  return choice;
}
