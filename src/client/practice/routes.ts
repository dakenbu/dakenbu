// Read filenames only. The manuscripts themselves load with PracticePage.
const filenames = Object.keys(import.meta.glob("../../../data/practice/*.json"));
export const previewOnly = import.meta.env.DEV && import.meta.env.MODE === "development" && !filenames.length;
const ids = previewOnly ? ["preview", "readings"] : filenames.map(passageId);

export function passageId(filename: string) {
  return filename.slice(filename.lastIndexOf("/") + 1, -".json".length);
}

export const longTextPath = "/practice/long-text";
export const endurancePath = "/practice/endurance";
export const overtimePath = "/practice/overtime";
export const practiceMenus = [
  {
    path: longTextPath,
    title: "長文打ち",
    description: "好きな文章を選んで、自分のペースで最後まで打ちます。",
    available: ids.length > 0,
  },
  {
    path: endurancePath,
    title: "耐久練習",
    description: "練習時間は3分・5分・10分から選べます。終わったら、ペースと正確率の変化を確認できます。",
    available: true,
  },
  {
    path: overtimePath,
    title: "延長戦",
    description: "持ち時間は30秒。ミスを抑えて、何秒まで延ばせるか挑戦しよう。",
    available: true,
  },
];

export function practiceRoute(path: string) {
  const clean = path.replace(/\/$/, "");
  if (clean === "/practice") return { title: "自主練", page: "menu" } as const;
  if (clean === endurancePath) return { title: "耐久練習", page: "endurance" } as const;
  if (clean === overtimePath) return { title: "延長戦", page: "overtime" } as const;
  if (clean === longTextPath) return { title: "長文打ち", page: "list" } as const;
  if (!clean.startsWith(longTextPath + "/")) return null;
  const id = clean.slice(longTextPath.length + 1);
  if (ids.includes(id)) return { title: "長文打ち", page: "passage", id } as const;
  return null;
}
