import oguraUrl from "../../../data/classics/OGURA.md?url&no-inline";
import sourcesUrl from "../../../data/classics/SOURCES.md?url&no-inline";
import type { OguraPoem } from "../../shared/ogura";

// Only identify a specific edition when the poem itself is visible.
export function OguraSources({ item }: { item?: OguraPoem }) {
  const license = "https://creativecommons.org/licenses/by-sa/";
  return <footer className="classic-sources" data-edition={item && item.id + "-v" + item.revision}>
    出典　日本語版 Wikisource 投稿者「<a href="https://ja.wikisource.org/wiki/小倉百人一首"
      target="_blank" rel="noreferrer">小倉百人一首</a>」（履歴は作品ページから）
    <a href="https://ja.wikisource.org/w/index.php?oldid=240235" target="_blank" rel="noreferrer">固定版 240235</a>
    <p>原典の利用条件は <a href={license + "4.0/deed.ja"} target="_blank" rel="noreferrer">CC BY-SA 4.0</a>
      （<a href={license + "3.0/legalcode.en"} target="_blank" rel="noreferrer">3.0</a> も併記）。
      打鍵部が抜粋・分割し、作者表記を校訂し、現代仮名の読み・ローマ字表記を作成。
      教材{item && `第${item.revision}版`}を <a href={license + "4.0/deed.ja"} target="_blank" rel="noreferrer">CC BY-SA 4.0</a> で提供します。
      翻案も同じ条件で共有してください。無保証です。</p>
    <a href={sourcesUrl} target="_blank" rel="noreferrer">出典と変更履歴（本文を含みます）</a>
    　<a href={oguraUrl} target="_blank" rel="noreferrer">全100首の採用記録</a>
    <p>出典や採用記録を開くと、答えも表示されます。</p>
  </footer>;
}
