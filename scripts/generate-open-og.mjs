// Generate domain-independent 1280x640 OGP / X cards for the home page and public courses
// using headless Google Chrome so Japanese typography and SVG figures render razor-sharp.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const CHROME =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function waveTrace(mode) {
  return Array.from({ length: 241 }, (_, i) => {
    const t = (i - 120) / 24;
    const a = 42 * Math.exp((-t * t) / 3.4);
    const v = mode === "wave" ? Math.cos(6 * t) : mode === "upper" ? 1 : -1;
    return `${i ? "L" : "M"}${(10 + i * 1.0).toFixed(2)} ${(56 - a * v).toFixed(2)}`;
  }).join(" ");
}

const QUANTUM_SVG = (() => {
  const wave = waveTrace("wave");
  const env = waveTrace("upper") + " " + waveTrace("lower");
  return `<svg class="motif motif-quantum" viewBox="0 0 260 112" fill="none" stroke="currentColor" aria-hidden="true">
    <path d="M6 56H254l-6 -3m6 3l-6 3 M130 104V8" stroke-width="1.2" opacity="0.55" />
    <path d="${env}" stroke-dasharray="3 4" stroke-width="1.2" opacity="0.6" />
    <path d="${wave} L250 56H10Z" fill="currentColor" fill-opacity="0.1" stroke="none" />
    <path d="${wave}" stroke-width="2.4" stroke-linejoin="round" />
    <g font-size="14" stroke="none" fill="currentColor" font-style="italic" font-family="Georgia, serif">
      <text x="18" y="25">Re ψ(x)</text><text x="242" y="75">x</text>
    </g>
  </svg>`;
})();

const PHYSICS_SVG = (() => {
  const length = 78;
  const angle = Math.PI / 4;
  const bobs = [-1, -0.5, 0, 0.5, 1]
    .map((k) => {
      const x = (120 + length * Math.sin(k * angle)).toFixed(2);
      const y = (14 + length * Math.cos(k * angle)).toFixed(2);
      const op = k === 1 ? 1 : k === -1 ? 0.45 : 0.22;
      const sw = k === 1 ? 2.1 : 1.1;
      const fill = k === 1 ? "currentColor" : "#FCFBF7";
      return `<g opacity="${op}"><path d="M120 14L${x} ${y}" stroke-width="${sw}" /><circle cx="${x}" cy="${y}" r="7" fill="${fill}" stroke-width="1.7" /></g>`;
    })
    .join("");
  return `<svg class="motif motif-physics" viewBox="0 0 240 124" fill="none" stroke="currentColor" aria-hidden="true">
    <path d="M90 14H150M120 14V108" opacity="0.5" stroke-dasharray="3 4" />
    <path d="M96 14H144" stroke-width="2.2" />
    <path d="M48 48a78 78 0 0 0 144 0" stroke-dasharray="3 4" opacity="0.6" />
    ${bobs}
    <path d="M120 43a29 29 0 0 0 20 -8 M175 76v28m-4 -6l4 6 4 -6" stroke-width="1.5" />
    <circle cx="120" cy="14" r="3.5" fill="currentColor" />
    <g font-size="14" stroke="none" fill="currentColor" font-style="italic" font-family="Georgia, serif">
      <text x="132" y="54">θ</text><text x="160" y="44">ℓ</text><text x="184" y="96">mg</text>
    </g>
  </svg>`;
})();

function renderHtml(card, iconDataUrl) {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px;
    height: 640px;
    overflow: hidden;
    background: #F7F6F0;
    color: #202622;
    font-family: "Hiragino Sans", "Hiragino Kaku Gothic ProN", "YuGothic", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .top-rule {
    position: fixed;
    top: 0; left: 0; right: 0;
    height: 10px;
    background: #176448;
  }
  .frame {
    position: absolute;
    inset: 28px 32px 24px;
    border: 1.5px solid #DEDAD0;
    border-radius: 16px;
    background: #F7F6F0;
    padding: 40px 44px;
    display: grid;
    grid-template-columns: 1.06fr 1fr;
    gap: 40px;
    align-items: center;
  }
  .left {
    display: flex;
    flex-direction: column;
    height: 100%;
    justify-content: space-between;
    position: relative;
  }
  .brand-row {
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .brand-icon {
    width: 56px;
    height: 56px;
    border-radius: 12px;
    display: block;
    flex: none;
  }
  .brand-name {
    position: relative;
    line-height: 1;
  }
  .brand-ruby {
    position: absolute;
    top: -13px;
    left: 2px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.24em;
    color: #58605A;
  }
  .brand-kanji {
    font-size: 32px;
    font-weight: 900;
    letter-spacing: 0.04em;
    color: #202622;
  }
  .mode-pill {
    margin-left: auto;
    padding: 6px 14px;
    border: 1.5px solid #B5CBBF;
    background: #E7F0EC;
    border-radius: 999px;
    font-size: 14px;
    font-weight: 700;
    color: #176448;
    white-space: nowrap;
  }
  .hero-copy {
    margin-top: 10px;
  }
  .eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    font-size: 15px;
    font-weight: 700;
    color: #176448;
    letter-spacing: 0.04em;
  }
  .eyebrow::before {
    content: "";
    width: 26px;
    height: 2.5px;
    background: #176448;
  }
  .eyebrow-num {
    font-family: "SF Mono", Menlo, monospace;
    font-size: 16px;
    font-weight: 700;
  }
  h1 {
    margin-top: 14px;
    font-size: ${card.titleSize}px;
    font-weight: 900;
    line-height: 1.24;
    letter-spacing: 0.015em;
    color: #202622;
  }
  h1 span {
    color: #176448;
  }
  .subtitle {
    margin-top: 16px;
    font-size: 20px;
    font-weight: 600;
    line-height: 1.6;
    color: #464E48;
  }
  .pills {
    margin-top: 22px;
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 8px 14px;
    background: #FCFBF7;
    border: 1.5px solid #D6D3C7;
    border-radius: 8px;
    font-size: 15px;
    font-weight: 700;
    color: #202622;
  }
  .pill::before {
    content: "";
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #176448;
  }
  .left-foot {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 12px;
    padding-top: 10px;
  }
  .url {
    font-family: "SF Mono", Menlo, monospace;
    font-size: 19px;
    font-weight: 700;
    color: #176448;
    letter-spacing: 0.01em;
  }
  .motif {
    color: #176448;
    opacity: 0.94;
    flex: none;
  }
  .motif-quantum { width: 218px; margin-bottom: -6px; }
  .motif-physics { width: 184px; margin-bottom: -10px; }

  /* Right card: live typing board preview */
  .board {
    background: #FCFBF7;
    border: 1.5px solid #CFCBC0;
    border-top: 6px solid #176448;
    border-radius: 0 0 14px 14px;
    box-shadow: 0 6px 0 #E5E1D5;
    padding: 24px 28px 24px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    height: 100%;
  }
  .board-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    font-family: "SF Mono", Menlo, monospace;
  }
  .q-num {
    font-size: 20px;
    font-weight: 700;
    color: #176448;
    letter-spacing: 0.04em;
  }
  .stats {
    display: flex;
    gap: 16px;
    font-size: 15px;
    font-weight: 700;
    color: #202622;
  }
  .stats span {
    font-family: "Hiragino Sans", sans-serif;
    font-size: 13px;
    font-weight: 600;
    color: #58605A;
    margin-left: 2px;
  }
  .bar-track {
    margin-top: 12px;
    height: 6px;
    border-radius: 999px;
    background: #E8E5DA;
    overflow: hidden;
  }
  .bar-fill {
    width: ${card.progressPct}%;
    height: 100%;
    background: #176448;
  }
  .prompt-area {
    margin: 22px 0 18px;
    text-align: center;
  }
  .prompt-jp {
    font-size: ${card.promptSize}px;
    font-weight: 900;
    line-height: 1.28;
    letter-spacing: 0.02em;
    color: #202622;
    white-space: nowrap;
  }
  .prompt-read {
    margin-top: 8px;
    font-size: 17px;
    font-weight: 600;
    letter-spacing: 0.08em;
    color: #58605A;
  }
  .prompt-roman {
    margin-top: 16px;
    padding: 12px 14px;
    border-radius: 8px;
    background: #F4F2EA;
    border: 1px solid #E3DFD3;
    font-family: "SF Mono", Menlo, monospace;
    font-size: ${card.romanSize}px;
    font-weight: 700;
    letter-spacing: 0.05em;
    white-space: nowrap;
  }
  .done { color: #176448; }
  .cur {
    display: inline-block;
    background: #176448;
    color: #FCFBF7;
    padding: 1px 7px;
    margin: 0 2px;
    border-radius: 5px;
  }
  .rest { color: #8A918B; }
  .note-box {
    border-left: 4px solid #176448;
    background: #F7F6F0;
    padding: 12px 16px;
    border-radius: 0 8px 8px 0;
  }
  .note-label {
    font-size: 12px;
    font-weight: 800;
    color: #176448;
    letter-spacing: 0.06em;
  }
  .note-text {
    margin-top: 4px;
    font-size: 16px;
    font-weight: 600;
    line-height: 1.45;
    color: #2E3530;
  }
  .board-foot {
    margin-top: 18px;
    padding-top: 14px;
    border-top: 1.5px solid #E3DFD3;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .next-word {
    font-size: 16px;
    font-weight: 700;
    color: #464E48;
  }
  .next-tag {
    font-size: 12px;
    font-weight: 800;
    color: #176448;
    margin-right: 10px;
  }
  .rank-cta:only-child { margin-left: auto; }
  .rank-cta {
    padding: 7px 14px;
    background: #176448;
    color: #FCFBF7;
    border-radius: 7px;
    font-size: 14px;
    font-weight: 800;
    white-space: nowrap;
    box-shadow: 0 3px 0 #0F4733;
  }
</style>
</head>
<body>
  <div class="top-rule"></div>
  <div class="frame">
    <div class="left">
      <div class="brand-row">
        <img class="brand-icon" src="${iconDataUrl}" alt="" />
        <div class="brand-name">
          <span class="brand-ruby">だけんぶ</span>
          <span class="brand-kanji">打鍵部</span>
        </div>
        <span class="mode-pill">60秒 · ログイン不要</span>
      </div>

      <div class="hero-copy">
        <div class="eyebrow">公開タイピング <span class="eyebrow-num">${card.index}</span></div>
        <h1>${card.titleHtml}</h1>
        <p class="subtitle">${card.subtitle}</p>
        <div class="pills">
          ${card.pills.map((p) => `<span class="pill">${p}</span>`).join("")}
        </div>
      </div>

      <div class="left-foot">
        <div class="url">${card.urlText}</div>
        ${card.motifSvg}
      </div>
    </div>

    <div class="board">
      <div>
        <div class="board-head">
          <div class="q-num">${card.qNum}</div>
          <div class="stats">
            <div>${card.timeLeft}<span>秒</span></div>
            <div>${card.kps}<span>打/秒</span></div>
            <div>${card.acc}<span>%</span></div>
          </div>
        </div>
        <div class="bar-track"><div class="bar-fill"></div></div>
      </div>

      <div class="prompt-area">
        <div class="prompt-jp">${card.promptJp}</div>
        <div class="prompt-read">${card.promptRead}</div>
        <div class="prompt-roman">
          <span class="done">${card.romanDone}</span><span class="cur">${card.romanCur}</span><span class="rest">${card.romanRest}</span>
        </div>
      </div>

      <div>
        <div class="note-box">
          <div class="note-label">${card.noteLabel}</div>
          <div class="note-text">${card.noteText}</div>
        </div>
        <div class="board-foot">
          ${card.nextWord ? `<div class="next-word"><span class="next-tag">次の問題</span>${card.nextWord}</div>` : ""}
          <div class="rank-cta">公開番付に挑戦 →</div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

const pageIllustrations = {
  practice: { src: "src/client/pages/home/window.webp" },
  "long-text": { src: "scripts/og-practice/long-text.webp", paper: true },
  ogura: { src: "scripts/og-practice/ogura.webp", paper: true },
  "ogura-17": { src: "src/client/practice/ogura-story-17/oke.webp" },
  karuta: { src: "src/client/pages/home/karuta.webp", paper: true },
  endurance: { src: "scripts/og-practice/endurance.webp" },
  overtime: { src: "scripts/og-practice/overtime.webp", paper: true },
};

function renderPoem({ number, segments, author }, icon) {
  // Reserve the bottom strip for X's title overlay. Keep each phrase in one column.
  const longest = Math.max(...segments.map(s => s.text.length));
  const size = Math.min(72, Math.floor(464 / longest));
  const authorSize = Math.min(48, Math.floor(450 / author.length));
  return `<!doctype html><html lang="ja"><meta charset="utf-8">
  <style>
    body { margin: 0; background: #F7F6F0; color: #202622; font-family: "Hiragino Sans", sans-serif; }
    main { margin: 36px 64px; border-top: 10px solid #176448; border-bottom: 2px solid #176448;
      height: 556px; display: grid; grid-template-columns: 310px 1fr; }
    section { margin: 36px 0 68px; border-right: 1px solid #b3c7bb; }
    header { display: flex; align-items: center; gap: 16px; font-size: 38px; font-weight: 700; }
    img { width: 68px; border-radius: 12px; }
    h1 { margin: 52px 0 0; font-size: 56px; color: #176448; line-height: 1.45; }
    small { display: block; font-size: 38px; }
    footer { margin-top: 40px; font-size: 18px; line-height: 1.6; }
    article { display: flex; flex-direction: row-reverse; justify-content: space-evenly;
      margin: 28px 0 64px; font-family: "Hiragino Mincho ProN", "Yu Mincho", serif; font-weight: 600; }
    span { writing-mode: vertical-rl; white-space: nowrap; font-size: ${size}px; line-height: 1; }
    .author { align-self: flex-end; font-size: ${authorSize}px; color: #176448; }
  </style>
  <main>
    <section><header><img src="${icon}">打鍵部</header>
      <h1>百人一首<small>第${number}番<br>一首通し</small></h1>
      <footer>日本語版 Wikisource 投稿者<br>『小倉百人一首』版 240235<br>打鍵部 校訂・分句　CC BY-SA 4.0</footer>
    </section>
    <article>${segments.map(s => `<span>${s.text}</span>`).join("")}<span class="author">${author}</span></article>
  </main></html>`;
}

async function renderPage({ index, page: [title, description], poem, oguraPage }, icon) {
  if (poem) return renderPoem(poem, icon);
  const art = pageIllustrations[oguraPage ? "ogura" : index];
  const illustration = art ? (await readFile(art.src)).toString("base64") : "";
  return `<!doctype html><html lang="ja"><meta charset="utf-8">
  <style>
    body { margin: 0; background: #F7F6F0; color: #202622; font-family: "Zen Kaku Gothic New", "Hiragino Sans", sans-serif; }
    main { margin: 48px 76px; border-top: 10px solid #176448; border-bottom: 2px solid #176448; height: 532px; }
    header { display: flex; align-items: center; gap: 20px; margin: 48px 0 52px; font-size: 44px; font-weight: 700; }
    header img { width: 78px; border-radius: 14px; }
    h1 { font-size: ${title.length > 15 ? 74 : 94}px; line-height: 1.3; margin: 0; color: #176448; }
    p { margin: 30px 0; font-size: 36px; line-height: 1.6; text-wrap: pretty; }
    .illustrated { display: grid; grid-template-columns: 684px 1fr; align-items: center; }
    .illustrated header { margin: 0 0 42px; }
    .illustrated p { margin: 24px 0 0; font-size: 34px; text-wrap: balance; word-break: keep-all; overflow-wrap: anywhere; }
    .illustrated > img { width: 100%; height: 420px; object-fit: contain; }
    ${index === "ogura-17" ? `
    /* 12コマの6コマ目。5:2の一枚より狭い窓で、桶の中央に寄る。 */
    .illustrated > img { min-width: 0; height: 280px; object-fit: cover; object-position: ${100 * 5 / 11}% 50%; }` : ""}
    /* Blend the artwork’s paper background into the card without changing transparent illustrations. */
    .paper { mix-blend-mode: multiply; filter: brightness(1.1) saturate(.9); }
  </style>
  <main class="${illustration ? "illustrated" : ""}">
    <section><header><img src="${icon}">打鍵部</header><h1>${title}</h1><p>${description}</p></section>
    ${illustration ? `<img class="${art.paper ? "paper" : ""}" src="data:image/webp;base64,${illustration}">` : ""}
  </main></html>`;
}

const pages = JSON.parse(await readFile("src/worker/lib/page-cards.json", "utf8"));
const poems = (await Promise.all(["pilot", "ogura"].map(async file =>
  JSON.parse(await readFile(`data/classics/${file}.json`, "utf8")),
))).flat();
// Use three-digit poem IDs so that ogura-017 never overwrites the story's ogura-17.
if (poems.length !== 100 || poems.some(({ number, id, segments }, i) =>
  number !== i + 1 || id !== `ogura-${String(number).padStart(3, "0")}` || segments.length !== 5
)) throw new Error("百人一首の歌番号・ID・句数を確認してください");

const CARDS = [
  ...Object.entries(pages).flatMap(([index, page]) => index === "ogura-full"
    ? poems.map(poem => ({ index: poem.id, page, poem, oguraPage: true, output: `public/og-${poem.id}.png` }))
    : [{ index, page, oguraPage: ["ogura-shimonoku", "ogura-author", "ogura-kimariji", "ogura-all"].includes(index),
        output: `public/og-${index}.png` }]),
  {
    output: "public/og-image.png",
    index: "home",
  },
  {
    output: "public/og-quantum.png",
    index: "01",
    titleSize: 56,
    titleHtml: `<span>量子力学</span><br>タイピング`,
    subtitle: "波動関数から量子もつれまで。<br>60秒で何語打てる？",
    pills: ["全200問・解説メモ付", "公開番付あり", "スマホ対応"],
    urlText: "/open/quantum",
    motifSvg: QUANTUM_SVG,
    qNum: "Q.07",
    timeLeft: "42.8",
    kps: "5.82",
    acc: "98.4",
    progressPct: 71,
    promptSize: 36,
    promptJp: "シュレーディンガー方程式",
    promptRead: "しゅれーでぃんがーほうていしき",
    romanSize: 20,
    romanDone: "shure-dhinga-",
    romanCur: "h",
    romanRest: "outeishiki",
    noteLabel: "今回打った用語メモ",
    noteText: "ハミルトニアンが分かれば、状態の時間発展を計算できる。",
    nextWord: "不確定性原理",
  },
  {
    output: "public/og-often.png",
    index: "02",
    titleSize: 52,
    titleHtml: `<span>物理学者なら</span><br>打てるタイピング`,
    subtitle: "講義やゼミの“あるある”200連発。<br>60秒で何問打てる？",
    pills: ["物理あるある200問", "公開番付あり", "スマホ対応"],
    urlText: "/open/often",
    motifSvg: PHYSICS_SVG,
    qNum: "Q.12",
    timeLeft: "38.4",
    kps: "6.14",
    acc: "99.1",
    progressPct: 64,
    promptSize: 48,
    promptJp: "あとは自明である",
    promptRead: "あとはじめいである",
    romanSize: 25,
    romanDone: "atohajimeid",
    romanCur: "e",
    romanRest: "aru",
    noteLabel: "物理あるあるメモ",
    noteText: "次の式までに、ノートを二ページ使った。",
    nextWord: "摩擦は無視する",
  },
  {
    output: "public/og-world.png",
    index: "03",
    titleSize: 56,
    titleHtml: "<span>世界の国と地域</span>",
    subtitle: "地図を塗りながら世界一周。<br>60秒で何問打てる？",
    pills: ["全218問", "公開番付あり", "スマホ対応"],
    urlText: "/open/world",
    motifSvg: `<svg class="motif" width="114" viewBox="0 0 120 100" fill="none" stroke="currentColor" stroke-width="3">
      <circle cx="60" cy="50" r="46"/><ellipse cx="60" cy="50" rx="22" ry="46"/>
      <path d="M14 50h92M21 26q39 12 78 0M21 74q39-12 78 0"/></svg>`,
    qNum: "Q.08",
    timeLeft: "39.6",
    kps: "3.28",
    acc: "98.5",
    progressPct: 66,
    promptSize: 52,
    promptJp: "ブラジル",
    promptRead: "ぶらじる",
    romanSize: 28,
    romanDone: "bura",
    romanCur: "j",
    romanRest: "iru",
    noteLabel: "ブラジル",
    noteText: "シュラスコは大串で焼いた肉を、目の前でそぎ切りにする。",
  },
];

const iconBase64 = (await readFile("public/icon-512.png")).toString("base64");
const iconDataUrl = `data:image/png;base64,${iconBase64}`;
const homeHtml = await readFile(new URL("./og-home.html", import.meta.url), "utf8");
const workDir = await mkdtemp(join(tmpdir(), "dakenbu-og-"));

try {
  for (const card of CARDS) {
    if (process.argv.includes("--ogura-pages-only") && !card.oguraPage) continue;
    if (process.argv.includes("--ogura-17-only") && card.index !== "ogura-17") continue;
    if (process.argv.includes("--world-only") && card.urlText !== "/open/world") continue;
    if (process.argv.includes("--pages-only") && !card.page) continue;
    const htmlPath = join(workDir, `${card.index}.html`);
    const outPath = resolve(card.output);
    const html = card.page ? await renderPage(card, iconDataUrl) : card.index === "home" ? homeHtml.replace("{{ICON}}", iconDataUrl) : renderHtml(card, iconDataUrl);
    await writeFile(htmlPath, html, "utf8");
    await execFileAsync(CHROME, [
      "--headless=new",
      "--disable-gpu",
      `--user-data-dir=${join(workDir, "profile")}`,
      "--disable-background-networking",
      "--no-first-run",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--window-size=1280,640",
      `--screenshot=${outPath}`,
      `file://${htmlPath}`,
    ]);
    console.log(`Generated ${card.output}`);
  }
} finally {
  await rm(workDir, { recursive: true, force: true });
}
