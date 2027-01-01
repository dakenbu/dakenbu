import { practiceDescription } from "../../shared/search-copy";
import { useEffect } from "react";
import { PracticeChoice, PracticeMethod, romanReady, usePersonalMethod, type PersonalMethod } from "../components/PracticeMethod";
import { asyncPage } from "../lib/async-page";
import { Link } from "../lib/router";
import { useUsage } from "../lib/usage";
import { PracticeLayout, row } from "./PracticeLayout";
import { endurancePath, karutaPath, longTextPath, oguraPath, oguraStoryPath, overtimePath, passageList, practiceMenus, previewOnly, type PracticeRoute } from "./routes";

export const practicePages = {
  [longTextPath]: asyncPage("長文打ち", () => import("./LongTextPage")),
  [oguraPath]: asyncPage("百人一首", () => import("./Classics.tsx")),
  [oguraStoryPath]: asyncPage("二本の指", () => import("./OguraStory")),
  [karutaPath]: asyncPage("打鍵かるた", () => import("./Karuta")),
  [endurancePath]: asyncPage("耐久練習", () => import("./EndurancePractice")),
  [overtimePath]: asyncPage("延長戦", () => import("./OvertimePractice")),
};

function PassageList({ choice }: { choice: PersonalMethod }) {
  // Prepare the reader while the visitor chooses a title, never on the home page.
  useEffect(() => {
    if (passageList.length) practicePages[longTextPath].hint();
  }, []);
  useUsage(passageList.length && !previewOnly ? "library" : null, "", romanReady(choice));
  if (!passageList.length) return <p>ただいま原稿を準備しています。</p>;
  const subjects = [...new Set(passageList.map(item => item.subject))];
  return (
    <>
      <p className="mb-5 text-sm text-ink-muted">教養編・学部編・専門編は、文章を読むときに必要な予備知識の目安です。</p>
      {subjects.map(subject => (
        <section key={subject} className="mb-8">
          <h2 className="mb-2 border-l-4 border-pine pl-3 font-bold text-pine">{subject}</h2>
          {passageList.filter(item => item.subject === subject).map(item => (
            <Link key={item.id} to={longTextPath + "/" + item.id} {...practicePages[longTextPath].intent} className={row}>
              <span className="flex flex-wrap items-baseline gap-3">
                <span className="text-xs font-bold text-pine">{item.level}</span>
                <span className="font-bold">{item.title}</span>
                <span className="ml-auto text-sm text-ink-muted">
                  {item.length}字
                </span>
              </span>
            </Link>
          ))}
        </section>
      ))}
    </>
  );
}

export default function PracticePage({ route }: { route: PracticeRoute }) {
  const choice = usePersonalMethod();
  if (!choice) return null;
  return <PracticeChoice value={choice}><PracticeContent route={route} choice={choice} /></PracticeChoice>;
}

function PracticeContent({ route, choice }: { route: PracticeRoute; choice: PersonalMethod }) {
  const methods = <div className="mb-5"><PracticeMethod choice={choice} /></div>;
  if (route.page === "list") return <PracticeLayout route={route}>{methods}<PassageList choice={choice} /></PracticeLayout>;
  if (route.page === "ogura-story") {
    const { Page } = practicePages[oguraStoryPath];
    return <Page choice={choice} />;
  }
  if (route.page === "ogura" || route.page === "karuta") {
    const { Page } = practicePages[route.page === "ogura" ? oguraPath : karutaPath];
    return <PracticeLayout route={route}><Page choice={choice} target={route.page === "ogura" ? route.target : undefined} /></PracticeLayout>;
  }
  if (route.page === "passage") {
    const { Page } = practicePages[longTextPath];
    return <Page route={route} />;
  }
  if (route.page === "endurance" || route.page === "overtime") {
    const { Page } = practicePages[route.page === "endurance" ? endurancePath : overtimePath];
    return <PracticeLayout route={route}><Page /></PracticeLayout>;
  }
  return (
    <PracticeLayout route={route}>
      <p className="mb-4 text-sm leading-6">{practiceDescription}</p>
      {methods}
      {practiceMenus.map(menu => (
        <Link key={menu.path} to={menu.path} {...(menu.available && practicePages[menu.path].intent)} className={row}>
          <h2 className="text-lg font-bold text-pine">{menu.title}{!menu.available && "（準備中）"}</h2>
          <p className="mt-2 text-sm">{menu.description}</p>
        </Link>
      ))}
    </PracticeLayout>
  );
}
