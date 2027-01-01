import summaries from "virtual:passage-summaries";
import { karutaPath, matchPage, oguraPath, oguraStoryPath } from "../../shared/page-routes";
import { oguraMeta } from "../../shared/search-copy";
import { passageSummary } from "./manuscript";
import { preview, readingPreview } from "./preview";

// Listing a passage only needs its label and character count.
export const previewOnly = import.meta.env.DEV && import.meta.env.MODE === "development" && !summaries.length;
export const passageList = previewOnly ? [preview, readingPreview].map(passageSummary) : summaries;

export function passageId(filename: string) {
  return filename.slice(filename.lastIndexOf("/") + 1, -".json".length);
}

export const longTextPath = "/practice/long-text";
export { karutaPath, oguraPath, oguraStoryPath };
export const endurancePath = "/practice/endurance";
export const overtimePath = "/practice/overtime";
export const practiceMenus = [
  {
    path: longTextPath,
    title: "長文打ち",
    description: "好きな文章を選んで、自分のペースで最後まで打ちます。",
    available: passageList.length > 0,
  },
  {
    path: oguraPath,
    title: "百人一首",
    description: "小倉百人一首の全100首をローマ字入力かJISかな入力で練習します。一首を通して打ったり、下の句や作者を当てたりできます。",
    available: true,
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
] as const;

export type PracticeRoute = NonNullable<ReturnType<typeof practiceRoute>>;

export function practiceRoute(path: string) {
  const clean = path.replace(/\/$/, "");
  if (clean === "/practice") return { title: "自主練", page: "menu" } as const;
  if (clean === endurancePath) return { title: "耐久練習", page: "endurance" } as const;
  if (clean === overtimePath) return { title: "延長戦", page: "overtime" } as const;
  if (clean === longTextPath) return { title: "長文打ち", page: "list" } as const;
  if (path.startsWith(oguraPath)) {
    const route = matchPage(path);
    if (route?.page === oguraPath) return { title: "百人一首", page: "ogura" } as const;
    if (route?.page === oguraStoryPath) return { title: "二本の指", page: "ogura-story" } as const;
    if (route?.page === "ogura-practice") {
      return { title: oguraMeta(route.path, route.target).heading, page: "ogura", target: route.target } as const;
    }
    return null;
  }
  if (clean === karutaPath) return { title: "打鍵かるた", page: "karuta" } as const;
  if (!clean.startsWith(longTextPath + "/")) return null;
  const id = clean.slice(longTextPath.length + 1);
  if (passageList.some(item => item.id === id)) return { title: "長文打ち", page: "passage", id } as const;
  return null;
}
