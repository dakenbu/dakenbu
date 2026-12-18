// Read filenames only. The manuscripts themselves load with PracticePage.
const filenames = Object.keys(import.meta.glob("../../../data/practice/*.json"));
export const previewOnly = import.meta.env.DEV && import.meta.env.MODE === "development" && !filenames.length;
const ids = previewOnly ? ["preview", "readings"] : filenames.map(passageId);

export function passageId(filename: string) {
  return filename.slice(filename.lastIndexOf("/") + 1, -".json".length);
}

export const longTextPath = "/practice/long-text";
export const practiceMenus = [
  {
    path: longTextPath,
    title: "長文打ち",
    description: "好きな文章を選んで、自分のペースで最後まで打ちます。",
    available: ids.length > 0,
  },
];

export const hasPractice = practiceMenus.some(menu => menu.available);

export function practiceRoute(path: string) {
  const clean = path.replace(/\/$/, "");
  if (clean === "/practice") return { title: "自主練", page: "menu" } as const;
  if (clean === longTextPath) return { title: "長文打ち", page: "list" } as const;
  if (!clean.startsWith(longTextPath + "/")) return null;
  const id = clean.slice(longTextPath.length + 1);
  if (ids.includes(id)) return { title: "長文打ち", page: "passage", id } as const;
  return null;
}
