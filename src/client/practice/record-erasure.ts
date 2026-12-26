// Each entry can fail independently. A successful removal is irreversible,
// so try every requested entry and distinguish partial from total failure.
function remove(key: string) {
  try {
    window.localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function eraseRecords(shared: string, kana: string, cheers?: string) {
  return { shared: remove(shared), kana: remove(kana), cheers: cheers ? remove(cheers) : undefined };
}

export type Erasure = ReturnType<typeof eraseRecords>;

export const recordNames = {
  endurance: "練習条件・完走記録・応援と残り時間のお知らせの設定",
  keys: "キー別の集計",
  overtime: "延長戦の記録",
};

const labels = {
  endurance: ["練習条件と英字・ローマ字の完走記録", "かな入力の完走記録"],
  keys: ["英字・ローマ字のキー別の集計", "かな入力のキー別の集計"],
  overtime: ["問題集の選択と英字・ローマ字の最長記録", "かな入力の最長記録"],
};

export function eraseNotice(which: keyof typeof recordNames, result: Erasure | null | undefined) {
  const target = recordNames[which];
  const failure = target + "を消せませんでした。";
  if (!result) return failure;
  const removed: string[] = [], failed: string[] = [];
  const [shared, kana] = labels[which];
  (result.shared ? removed : failed).push(shared);
  (result.kana ? removed : failed).push(kana);
  if (result.cheers !== undefined) (result.cheers ? removed : failed).push("応援と残り時間のお知らせの設定");
  if (!removed.length) return failure;
  if (!failed.length) return target + "を消しました。";
  return removed.join("、") + "を消しました。" + failed.join("、") + "は消せませんでした。";
}

// A same-document write does not fire a storage event here. A screen
// reopened through the menu can wait for the outstanding writes it missed.
export function recordWrites() {
  const pending = new Set<Promise<unknown>>();
  return {
    track<T>(change: Promise<T>) {
      pending.add(change);
      const done = () => pending.delete(change);
      void change.then(done, done);
      return change;
    },
    wait: () => pending.size ? Promise.allSettled(pending) : undefined,
  };
}
