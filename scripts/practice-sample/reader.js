import { normalizeReading } from "../../src/shared/typing-engine.ts";
import { createWordEngine } from "../../src/shared/word-typing.ts";

// 原稿を含むスクリプト自体も、起動後の DOM には残さない。
document.currentScript.remove();
const { title, segments, roles, shortRoles, author, notes, credit, references } = SAMPLE;
const firstVerse = segments.length - 5;
const hasPhrases = segments.some(s => s.displayPhrases || s.readingPhrases);
const isTyped = role => role === "t" || role === "v";
const find = selector => document.querySelector(selector);
const page = find("article");
const intro = find("#intro");
const advance = find("#advance");
const after = find("#after");
const readingLine = find("#reading");
// 折りの境目で絵が途切れないよう、挿入前に各画像を DOM 外で読み込む。
const illustrations = ILLUSTRATIONS?.map(cue => {
  const image = document.createElement("img");
  image.className = "illustration";
  image.alt = "";
  image.decoding = "sync";
  image.src = cue.src;
  return { cue, image };
});
let selectedRoles = roles;
let index = -1;
let engine;
let currentIllustration;

function append(parent, tag, text = "", className = "") {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = className;
  parent.append(element);
  return element;
}

function setLine(line, text, phrases, breakSentences = false) {
  line.textContent = phrases ? "" : text;
  if (!phrases) return;
  for (const [i, phrase] of phrases.entries()) {
    append(line, "span", phrase, "phrase");
    if (breakSentences && i < phrases.length - 1 && /。[\p{Pe}\p{Pf}]*$/u.test(phrase)) {
      append(line, "br");
    }
  }
}

function appendProse({ display, displayPhrases }, previous = false) {
  const line = append(page, "p", "", previous ? "previous" : "");
  setLine(line, display, displayPhrases, !previous);
}

if (shortRoles) {
  const group = append(intro, "fieldset");
  append(group, "legend", "打つ量（かな・句読点）");
  const choices = [["短め", shortRoles], ["ふつう", roles], ["全文", roles.replaceAll("r", "t")]];
  for (const [name, pattern] of choices) {
    const count = segments.reduce((sum, { reading }, i) =>
      sum + (isTyped(pattern[i]) ? [...reading].length : 0), 0);
    const label = append(group, "label");
    const radio = append(label, "input");
    radio.type = "radio";
    radio.name = "amount";
    radio.value = name;
    radio.checked = name === "ふつう";
    radio.addEventListener("change", () => { selectedRoles = pattern; });
    label.append(`${name} ${count}字`);
  }
}

function showAfterword() {
  const commentary = append(after, "details");
  append(commentary, "summary", "歌のあとで");
  for (const note of notes) append(commentary, "p", note);
  const sources = append(after, "details");
  append(sources, "summary", "出典・利用条件");
  append(sources, "p", credit);
  const list = append(sources, "ol");
  for (const { title, citation, locator, url } of references) {
    append(list, "li", [title, citation, locator, url].filter(Boolean).join("\n"));
  }
}

function guidePhrases({ reading: raw, readingPhrases }, reading) {
  if (!readingPhrases || normalizeReading(raw) !== reading) return null;
  // 全体の前後を除くと正規化で長さは変わらない。substring で両端を読みの範囲に収める。
  let end = raw.trimStart().length - raw.length;
  return readingPhrases.map(phrase => {
    const start = end;
    end += phrase.length;
    return reading.substring(start, end);
  }).filter(Boolean);
}

function updateGuide(missed = false) {
  const { reading, typedRomaji, remainingRomaji = "", kanaIndex = 0 } = engine?.getDisplayState() ?? {};
  find("#guide").hidden = !engine;
  if (reading && readingLine.textContent !== reading) {
    setLine(readingLine, reading, guidePhrases(segments[index], reading));
  }
  find("#typed").textContent = typedRomaji ?? "";
  find("#next").textContent = remainingRomaji.slice(0, 1);
  find("#rest").textContent = remainingRomaji.slice(1);
  find("#miss").textContent = missed ? "もう一度" : "";

  if (ILLUSTRATIONS && currentIllustration) {
    const { cue, image } = currentIllustration;
    // 句点で次の行に移った後は、別の入力行でも最終コマを保つ。
    const last = cue.frames - 1;
    const frame = index + 1 === cue.from ? kanaIndex : last;
    if (frame === currentIllustration.kanaIndex) return;
    // 軽減中も確定位置を記録し、途中のコマだけ表示を見送る。
    currentIllustration.kanaIndex = frame;
    if (frame > 0 && frame < last && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    image.style.objectPosition = `${100 * frame / last}% 50%`;
  }
}

function showIllustration(number) {
  const next = illustrations.find(({ cue }) => cue.from <= number && number <= cue.to);
  if (next === currentIllustration) return;
  currentIllustration?.image.remove();
  currentIllustration = next;
  if (!next) return;
  next.kanaIndex = -1;
  page.before(next.image);
}

function show(position, pause = false) {
  index = position;
  if (ILLUSTRATIONS) showIllustration(position + 1);
  const cover = index === -1;
  const finished = index === segments.length;
  const poem = index >= firstVerse;
  page.replaceChildren();
  page.classList.toggle("poem", poem);
  page.classList.toggle("phrased", hasPhrases && !cover && !poem);
  after.replaceChildren();
  if (cover) {
    append(page, "h1", title);
  } else if (poem) {
    for (let i = firstVerse; i <= index && i < segments.length; i++) {
      append(page, "p", segments[i].display, i === index && !pause ? "current" : "");
    }
    if (finished) {
      append(page, "p", `作者　${author}`, "author");
      showAfterword();
    }
  } else {
    if (index) appendProse(segments[index - 1], true);
    appendProse(segments[index]);
  }

  const typing = !pause && isTyped(selectedRoles[index]);
  engine = typing ? createWordEngine(segments[index], { digits: true }) : null;
  // 同じ読みの区間が続いても、区切りは区間ごとに選び直す。
  readingLine.replaceChildren();
  updateGuide();
  if ((!cover && intro.contains(document.activeElement)) || (typing && document.activeElement === advance)) {
    page.focus({ preventScroll: true });
  }
  intro.hidden = !cover;
  advance.hidden = typing;
  find("#advance span").textContent = cover ? "始める" : finished ? "表紙に戻る" : pause ? "最後の句へ" : "次へ";
}

advance.addEventListener("click", () => {
  if (!engine) show(index === segments.length ? -1 : index + 1);
});
find("#direction").addEventListener("click", () => {
  const vertical = page.classList.toggle("vertical");
  find("#direction span").textContent = vertical ? "横書きにする" : "縦書きにする";
  page.focus({ preventScroll: true });
});

document.addEventListener("keydown", event => {
  const { key } = event;
  const activation = key === "Enter" || key === " ";
  if (event.repeat) {
    if (activation) event.preventDefault();
    return;
  }
  if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
  // 操作部品の Enter / Space はブラウザの標準操作に任せる。
  if (activation && event.target.closest?.("button, input, summary")) return;
  if (key === "Enter" && !engine && index < segments.length) {
    event.preventDefault();
    advance.click();
  } else if (engine && key.length === 1) {
    event.preventDefault();
    const { accepted, wordCompleted } = engine.inputKey(key);
    if (accepted && wordCompleted) {
      // 第四句だけは、その場で次の操作を待つ。
      if (index === segments.length - 2) show(index, true);
      else show(index + 1);
    } else {
      updateGuide(!accepted);
    }
  }
});

show(-1);
