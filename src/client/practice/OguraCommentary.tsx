import { useEffectEvent, useLayoutEffect, useRef } from "react";
import type { Catalogue, Commentary } from "../../../scripts/ogura-commentary";
import type { OguraPoem } from "../../shared/ogura";
import { PageLinkIcon } from "../components/PageLinkIcon";
import "./ogura-commentary.css";

declare const __OGURA_COMMENTARY__: Catalogue;

function Source({ title, locator, url }: Commentary["poemSource"]) {
  return <>{url ? <a href={url} target="_blank" rel="noopener noreferrer">{title}<PageLinkIcon newTab /></a> : title}　{locator}</>;
}

function Sections({ body, onRestore }: { body: Commentary; onRestore?: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  // A parent can render synchronously during pageshow. Keep this listener
  // registered until its turn, even if the callback changes in that render.
  const restore = useEffectEvent((event: PageTransitionEvent) => {
    if (event.persisted) onRestore?.();
  });
  useLayoutEffect(() => {
    // A page restored from the back-forward cache keeps native details state.
    const close = () => root.current?.querySelectorAll("details").forEach(section => { section.open = false; });
    window.addEventListener("pagehide", close);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("pagehide", close);
      window.removeEventListener("pageshow", restore);
    };
  }, []);
  return <div className="ogura-commentary" ref={root}>
    <details>
      <summary>歌の解説</summary>
      <h3>{body.title}</h3>
      <h4>現代語訳</h4>
      <p>{body.translation}</p>
      <h4>鑑賞</h4>
      {body.commentary.map((paragraph, i) => <p key={i}>{paragraph}</p>)}
    </details>
    <details>
      <summary>言葉の解説</summary>
      <dl>{body.words.map(({ term, reading, meaning }, i) => <div key={i}>
        <dt>{term}{reading && `（${reading}）`}</dt>
        <dd>{meaning}</dd>
      </div>)}</dl>
    </details>
    <details>
      <summary>歌の背景</summary>
      {body.background.map((paragraph, i) => <p key={i}>{paragraph}</p>)}
    </details>
    <details>
      <summary>現代語訳と鑑賞の参考文献</summary>
      <ol>{body.references.map((source, i) => <li key={i}><Source {...source} /></li>)}</ol>
      <h4>五句の出典</h4>
      <p><Source {...body.poemSource} /></p>
    </details>
  </div>;
}

export function OguraCommentary({ item, onRestore }: { item: OguraPoem; onRestore?: () => void }) {
  if (typeof __OGURA_COMMENTARY__ === "undefined") return null;
  const body = __OGURA_COMMENTARY__[item.id];
  if (body === undefined) return null;
  if (!body || body.id !== item.id || body.number !== item.number || body.poemRevision !== item.revision) {
    return <p className="ogura-commentary">第{item.number}番の解説を表示できません。</p>;
  }
  return <Sections key={item.id} body={body} onRestore={onRestore} />;
}
