export type InputMethod = "roman" | "kana";
export type MethodChoice = { method: InputMethod; notice?: string };

const personalKey = "dakenbu_training_method_v1";
const mayNeedToChoose = "再読み込みすると、入力方式を選び直す必要があるかもしれません";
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

// Called once on entry, outside render. Reading storage itself can throw.
export function openMethod(owner: Owner): MethodChoice {
  const key = keyFor(owner);
  if (!key) return { method: "roman" };
  let failed = false;
  try {
    const method = known(window.sessionStorage.getItem(key));
    if (method) return { method };
  } catch { failed = true; }

  let method: InputMethod = "roman";
  if (owner === "personal") {
    try {
      method = known(window.localStorage.getItem(key)) ?? "roman";
      // Pin even the initial default to this tab. A failed read must never
      // replace a choice that may still be present in either store.
      if (!failed) window.sessionStorage.setItem(key, method);
    } catch { failed = true; }
  }
  return failed ? { method, notice: mayNeedToChoose } : { method };
}

// Explicit choices (including a re-selection) are the only writes that
// change the browser default. Progress and its locks are independent.
export function selectMethod(owner: Owner, method: InputMethod): MethodChoice {
  const key = keyFor(owner);
  if (!key) return { method };
  let notice: string | undefined;
  try {
    window.sessionStorage.setItem(key, method);
  } catch {
    notice = mayNeedToChoose;
    // Otherwise an old tab value would outrank a successful browser save.
    try { window.sessionStorage.removeItem(key); } catch { /* best effort */ }
  }
  if (owner === "personal") {
    try { window.localStorage.setItem(key, method); }
    catch { notice ??= tabOnly; }
  }
  return { method, notice };
}
