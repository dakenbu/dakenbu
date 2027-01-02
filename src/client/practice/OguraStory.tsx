import { ogura } from "../../shared/ogura";
import { OguraCommentary } from "./OguraCommentary";
import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { oguraPath } from "../../shared/page-routes";
import { PageLinkIcon } from "../components/PageLinkIcon";
import { PracticeMethod, romanReady, type PersonalMethod } from "../components/PracticeMethod";
import { Link } from "../lib/router";
import { amounts, author, createStoryReader, credit, firstVerse, notes, references, segments, title } from "./ogura-story";
import oke from "./ogura-story-17/oke.webp?url&no-inline";
import hitotsu from "./ogura-story-17/hitotsu.webp?url&no-inline";
import futatsu from "./ogura-story-17/futatsu.webp?url&no-inline";
import fold1 from "./ogura-story-17/fold-1.webp?url&no-inline";
import fold2 from "./ogura-story-17/fold-2.webp?url&no-inline";
import fold3 from "./ogura-story-17/fold-3.webp?url&no-inline";
import "./ogura-story.css";

const strips: Record<string, string> = {
  "oke.webp": oke, "hitotsu.webp": hitotsu, "futatsu.webp": futatsu,
  "fold-1.webp": fold1, "fold-2.webp": fold2, "fold-3.webp": fold3,
};

function Illustration({ src, position }: { src: string; position: number }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return <img className="story-illustration" alt="" decoding="sync" src={strips[src]}
    style={{ objectPosition: position + "% 50%" }} onError={() => setFailed(true)} />;
}

function Line({ text, phrases, current }: { text: string; phrases?: string[]; current?: boolean }) {
  if (!phrases) return text;
  return phrases.map((phrase, i) => <Fragment key={i}>
    <span className="story-phrase">{phrase}</span>
    {current && i < phrases.length - 1 && /。[\p{Pe}\p{Pf}]*$/u.test(phrase) && <br />}
  </Fragment>);
}

function StoryText({ index, pause }: { index: number; pause: boolean }) {
  if (index < 0) return <h1>{title}</h1>;
  if (index >= firstVerse) return <>
    {segments.slice(firstVerse, index + 1).map((verse, i) =>
      <p key={i} className={!pause && i + firstVerse === index ? "story-current" : undefined}>{verse.display}</p>)}
    {index === segments.length && <p className="story-author">作者　{author}</p>}
  </>;
  const previous = segments[index - 1];
  const current = segments[index];
  return <>
    {previous && <p className="story-previous">
      <Line text={previous.display} phrases={previous.phrases?.displayPhrases} />
    </p>}
    <p><Line text={current.display} phrases={current.phrases?.displayPhrases} current /></p>
  </>;
}

function Afterword({ onRestore }: { onRestore: () => void }) {
  const item = ogura.find(p => p.id === "ogura-017" && p.number === 17 && p.author === author &&
    p.segments.length === 5 && p.segments.every(({ text, reading }, i) =>
      text === segments[firstVerse + i].display && reading === segments[firstVerse + i].reading));
  return <>
    <details>
      <summary>歌のあとで</summary>
      {notes.map(note => <p key={note}>{note}</p>)}
    </details>
    {item && <OguraCommentary item={item} onRestore={onRestore} />}
    <details>
      <summary>出典・利用条件</summary>
      <p>{credit.split(/(https:\/\/[^\s）]+)/u).map((part, i) => part.startsWith("https://")
        ? <a key={i} href={part} target="_blank" rel="noopener noreferrer">{part}</a> : part)}</p>
      <ol>
        {references.map(({ title, citation, locator, url }) => <li key={url}>
          <a href={url} target="_blank" rel="noopener noreferrer">{title} <PageLinkIcon newTab /></a>
          <br />{citation}　{locator}
        </li>)}
      </ol>
    </details>
  </>;
}

export default function OguraStory({ choice }: { choice: PersonalMethod }) {
  const book = useRef<HTMLDivElement>(null);
  const advanceButton = useRef<HTMLButtonElement>(null);
  const illustrations = useRef<HTMLImageElement[]>([]);
  const [vertical, setVertical] = useState(false);
  const [selected, setSelected] = useState(amounts[1]);
  const [reader] = useState(createStoryReader);
  const [page, setPage] = useState(reader.page);
  const { index, scene, frame, pause, guide, missed } = page;
  const cover = index === -1;
  const finished = index === segments.length;
  const disabled = cover && !romanReady(choice);

  useEffect(() => {
    // Keep the strips available between scenes and on a second reading.
    if (illustrations.current.length) return;
    illustrations.current = Object.values(strips).map(src => {
      const image = new Image();
      image.decoding = "sync";
      image.src = src;
      void image.decode?.().catch(() => { /* The text works without the illustration. */ });
      return image;
    });
  }, []);

  function advance() {
    if (disabled || reader.page.guide) return;
    setPage(reader.advance(selected));
    // Tab from the page reaches the return link even during a typing line.
    book.current?.focus({ preventScroll: true });
  }

  function returnToCover() {
    // The reader updates before React removes the restoration listener.
    if (reader.page.index === segments.length) advance();
  }

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const { target, key } = event;
    if (event.defaultPrevented || (target instanceof Element && target !== document.body &&
      target !== document.documentElement && !book.current?.contains(target))) return;
    const advanceKey = key === " " || key === "Enter";
    const modified = event.isComposing || event.keyCode === 229 || event.ctrlKey ||
      event.metaKey || event.altKey || event.shiftKey || event.getModifierState("AltGraph");
    if (target instanceof Element && target.closest("a, button, input, textarea, select, summary, details, [contenteditable]")) {
      if (advanceKey && (event.repeat || modified) && target === advanceButton.current) event.preventDefault();
      return;
    }
    const current = reader.page;
    if (modified || disabled || current.index === segments.length) return;
    if (advanceKey && !current.guide) {
      if (current.index === -1) {
        const rect = advanceButton.current?.getBoundingClientRect();
        if (!rect || rect.top < 0 || rect.bottom > window.innerHeight ||
          rect.left < 0 || rect.right > window.innerWidth) return;
      }
      event.preventDefault();
      if (!event.repeat) advance();
    } else if (current.guide && key.length === 1) {
      event.preventDefault();
      // Holding Space into a typing line must neither scroll nor count as a miss.
      if (key === " " || event.repeat) return;
      setPage(reader.input(key, !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches));
    }
  });
  useLayoutEffect(() => {
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useLayoutEffect(() => {
    // The reader may have scrolled through the sources or enlarged the cover.
    if (index === 0 || cover) book.current?.scrollIntoView?.({ block: "start", behavior: "instant" });
  }, [index, cover]);

  return <div className="ogura-story" ref={book} tabIndex={-1}>
    <header>
      <Link to={oguraPath} className="action-link"><span>百人一首へ戻る</span></Link>
      <strong>物語で学ぶ百人一首　<span>第17番</span></strong>
      <button type="button" className="btn-scissor-light" onClick={() => {
        setVertical(!vertical);
        book.current?.focus({ preventScroll: true });
      }}><span>{vertical ? "横書きにする" : "縦書きにする"}</span></button>
    </header>
    <div className="story-stage">
      {scene && <Illustration key={scene.src} src={scene.src} position={100 * frame / (scene.frames - 1)} />}
      <article aria-live="polite" data-vertical={vertical}
        className={cover ? "story-cover" : index >= firstVerse ? "story-poem" : "story-prose"}>
        <StoryText index={index} pause={pause} />
      </article>
    </div>
    <footer>
      {cover && <div className="story-intro">
        <p>スペースキーか「次へ」で進みます。<br />ガイドが出たらローマ字で打ちます。</p>
        <PracticeMethod choice={choice} />
        <p>{choice.method === "kana" && "「英字・ローマ字」を選んでください。"}キーボードを英数にしてください。</p>
        <fieldset>
          <legend>打つ量（かな・句読点）</legend>
          {amounts.map(item => <label key={item.name}>
            <input type="radio" name="amount" autoComplete="off" value={item.name}
              checked={selected === item} onChange={() => setSelected(item)} />
            {item.name} {item.count}字
          </label>)}
        </fieldset>
      </div>}
      {guide && <div className="story-guide">
        <p className="story-reading"><Line text={guide.reading}
          phrases={guide.reading === segments[index].reading ? segments[index].phrases?.readingPhrases : undefined} /></p>
        <p className="story-romaji font-mono"><span>{guide.typedRomaji}</span><mark>{guide.remainingRomaji[0]}</mark>{guide.remainingRomaji.slice(1)}</p>
        <p role="status">{missed && "もう一度"}</p>
      </div>}
      {finished && <Afterword onRestore={returnToCover} />}
      {!guide && <button type="button" className="btn-keycap" ref={advanceButton} disabled={disabled}
        onClick={e => { if (e.detail <= 1) advance(); }}>
        {cover ? "始める" : finished ? "表紙に戻る" : pause ? "最後の句へ" : "次へ"}
      </button>}
    </footer>
  </div>;
}
