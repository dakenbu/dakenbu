import { practiceDescription } from "../../shared/search-copy";
import { loadBodies, searchPassages, searchTerms, type SearchResult } from "./passage-search";
import { useEffect, useRef, useState } from "react";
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
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const terms = searchTerms(query);
  const searching = terms.length > 0;
  const [bodies, setBodies] = useState<Awaited<ReturnType<typeof loadBodies>> | null>();
  useEffect(() => {
    if (!searching || bodies !== undefined) return;
    let active = true;
    void loadBodies().then(
      data => { if (active) setBodies(data); },
      () => { if (active) setBodies(null); },
    );
    return () => { active = false; };
  }, [searching, bodies]);

  function changeQuery(value: string) {
    setQuery(value);
    if (!searchTerms(value).length && bodies === null) setBodies(undefined);
  }

  if (!passageList.length) return <p>ただいま原稿を準備しています。</p>;
  const results: SearchResult[] = !searching ? passageList : bodies ? searchPassages(passageList, bodies, terms) : [];
  const subjects = [...new Set(passageList.map(item => item.subject))]
    .filter(subject => results.some(item => item.subject === subject));
  return (
    <>
      <p className="mb-5 text-sm text-ink-muted">教養編・学部編・専門編は、文章を読むときに必要な予備知識の目安です。</p>
      <div className="mb-5">
        <label htmlFor="passage-search" className="font-bold">本文も含めて検索</label>
        <div className="my-2 flex items-center gap-2">
          <input id="passage-search" ref={input} type="search" autoComplete="off" spellCheck={false}
            className="min-h-11 min-w-0 flex-1 rounded border border-rule-strong bg-paper-white px-3 text-base focus:outline-pine [&::-webkit-search-cancel-button]:hidden"
            value={query} onChange={event => changeQuery(event.target.value)} aria-describedby="passage-search-help" />
          {query && <button type="button" className="btn-scissor-light shrink-0"
            onClick={() => { changeQuery(""); input.current?.focus(); }}><span className="px-3 py-2">クリア</span></button>}
        </div>
        <p id="passage-search-help" className="text-sm text-ink-muted">題名・分野・レベル・本文から、空白で区切ったすべての語を含む文章を探します。</p>
        {searching && (bodies === null ? (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <p role="alert">本文を読み込めませんでした。検索語は残っています。</p>
            <button type="button" className="btn-scissor" onClick={() => { input.current?.focus(); setBodies(undefined); }}>
              <span className="px-3 py-2">本文を再読み込み</span>
            </button>
          </div>
        ) : (
          <p role="status" className="mt-3 font-bold">{!bodies ? "本文を読み込み中…" :
            results.length ? results.length + "件" : "0件です。検索語を変えてみてください。"}</p>
        ))}
      </div>
      {subjects.map(subject => (
        <section key={subject} className="mb-8">
          <h2 className="mb-2 border-l-4 border-pine pl-3 font-bold text-pine">{subject}</h2>
          {results.filter(item => item.subject === subject).map(item => (
            <Link key={item.id} to={longTextPath + "/" + item.id} {...practicePages[longTextPath].intent} className={row}>
              <span className="flex flex-wrap items-baseline gap-3">
                <span className="text-xs font-bold text-pine">{item.level}</span>
                <span className="font-bold">{item.title}</span>
                <span className="ml-auto text-sm text-ink-muted">
                  {item.length}字
                </span>
              </span>
              {item.excerpt && <span className="mt-2 block text-sm text-ink-muted [overflow-wrap:anywhere]">{item.excerpt}</span>}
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
