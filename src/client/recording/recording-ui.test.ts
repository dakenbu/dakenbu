// @vitest-environment jsdom
/// <reference types="node" />
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import PrivacyPage from "../pages/PrivacyPage";
import * as availability from "./availability";
import { recordingCorners, recordingMarker, recordingMarkerCells } from "./frame";
import { RecordingLayout, RecordingMarkers, RecordingResult, RecordingStart } from "./Recording";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it.each(["preview", "live"] as const)("%s の四隅に、その回の11×11マスと指定の余白を置く", phase => {
  const target = { runId: 0x94b4cfc1, phase };
  const style = document.createElement("style");
  style.textContent = readFileSync("src/client/recording/recording.css", "utf8");
  const frame = document.createElement("div");
  frame.className = "recording-frame";
  frame.innerHTML = renderToStaticMarkup(createElement(RecordingMarkers, { target }));
  document.body.append(style, frame);
  const { grid, sizeCss, gapCss, borderCss, paddingCss, dark } = recordingMarker;
  expect(getComputedStyle(frame).paddingTop).toBe(borderCss + paddingCss + "px");
  expect(getComputedStyle(frame).backgroundColor).toBe("rgb(247, 246, 240)");
  expect(frame.querySelectorAll("svg")).toHaveLength(4);
  for (const corner of recordingCorners) {
    const svg = frame.querySelector(`svg[data-corner="${corner}"]`)!;
    const css = getComputedStyle(svg);
    expect(corner.startsWith("top") ? css.top : css.bottom).toBe(gapCss + "px");
    expect(corner.endsWith("Left") ? css.left : css.right).toBe(gapCss + "px");
    expect(svg.getAttribute("viewBox")).toBe("0 0 11 11");
    expect(svg.getAttribute("width")).toBe(String(sizeCss));
    expect(svg.getAttribute("height")).toBe(String(sizeCss));
    expect(svg.querySelectorAll("path")).toHaveLength(1);
    const path = svg.querySelector("path")!;
    expect(path.getAttribute("fill")).toBe(dark);
    const pattern = new Uint8Array(grid * grid);
    for (const [, x, y] of path.getAttribute("d")!.matchAll(/M(\d+) (\d+)h1v1h-1Z/g)) {
      pattern[Number(y) * grid + Number(x)]++;
    }
    expect(pattern).toEqual(recordingMarkerCells(target, corner));
  }
});

const actions = {
  open: vi.fn(), share: vi.fn(), cancel: vi.fn(), discard: vi.fn(), start: vi.fn(),
  countdown: vi.fn(), stop: vi.fn(), download: vi.fn(),
};

const cornerHelp = "四隅を画面内に収め、マウスポインターや重なるウィンドウをどけてください。";
const zoomHelp = "難しければページ倍率を100%にしてください。";

it.each(["waiting", "preparing", "recording"] as const)("%s で練習中と停止ボタン上の Shift+Enter だけを受け付ける", phase => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const input = document.body.appendChild(document.createElement("input"));
  const other = document.body.appendChild(document.createElement("input"));
  const dialog = document.body.appendChild(document.createElement("dialog"));
  const stop = vi.fn();
  const state = { phase, target: { phase: "live", runId: 1 } } as const;
  const enter = (target: HTMLElement, options: KeyboardEventInit = {}) => target.dispatchEvent(
    new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter", shiftKey: true, ...options }));
  try {
    flushSync(() => root.render(createElement(RecordingLayout, {
      recording: { state, actions: { ...actions, stop }, onConfirm: vi.fn(), confirmed: true, available: true },
      input: { current: input }, active: true, children: null,
    })));
    const button = host.querySelector("button")!;
    expect(button.getAttribute("aria-keyshortcuts")).toBe("Shift+Enter");
    expect(button.querySelector("kbd")?.textContent).toBe("Shift+Enter");
    for (const options of [{ shiftKey: false }, { ctrlKey: true }, { metaKey: true }, { altKey: true },
      { key: "Escape" }, { isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
      expect(enter(input, options)).toBe(true);
    }
    input.focus();
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    expect(enter(input)).toBe(true);
    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    input.addEventListener("keydown", e => e.preventDefault(), { once: true });
    expect(enter(input)).toBe(false);
    dialog.open = true;
    expect(enter(input)).toBe(true);
    dialog.open = false;
    expect(enter(other)).toBe(true);
    expect(enter(document.body.appendChild(document.createElement("button")))).toBe(true);
    expect(stop).not.toHaveBeenCalled();
    for (const target of [input, document.body, button]) {
      input.blur();
      target.focus();
      expect(enter(target)).toBe(false);
      expect(stop).toHaveBeenCalledExactlyOnceWith("user");
      stop.mockClear();
    }
  } finally {
    root.unmount();
  }
  expect(enter(document.body)).toBe(true);
  expect(stop).not.toHaveBeenCalled();
});

it("同じ停止ボタンで押し始めたSpaceだけを、フォーカス復帰後も離した時に一度処理する", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const stop = vi.fn();
  function show(runId: number | null) {
    const state = runId === null ? { phase: "idle" } as const
      : { phase: "recording", target: { phase: "live", runId } } as const;
    flushSync(() => root.render(createElement(RecordingLayout, {
      recording: { state, actions: { ...actions, stop }, onConfirm: vi.fn(), confirmed: runId !== null, available: true },
      input: { current: null }, active: runId !== null, children: null,
    })));
    return host.querySelector("button");
  }
  let button = show(1)!;
  const space = (type: string, options: KeyboardEventInit = {}) => button.dispatchEvent(
    new KeyboardEvent(type, { key: " ", code: "Space", bubbles: true, cancelable: true, ...options }));
  try {
    space("keydown");
    expect(show(null)).toBeNull();
    button = show(2)!;
    expect(space("keyup")).toBe(true);
    for (const options of [{ shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true },
      { isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
      space("keydown", options);
      expect(space("keyup")).toBe(true);
    }
    button.focus();
    space("keydown");
    button.blur();
    button.focus();
    space("keydown", { repeat: true });
    expect(stop).not.toHaveBeenCalled();
    expect(space("keyup")).toBe(false);
    expect(space("keyup")).toBe(true);
    expect(stop).toHaveBeenCalledExactlyOnceWith("user");
  } finally {
    root.unmount();
  }
});

it("見本と音と共有元の準備が整い、本人が押したときだけ開始する", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onConfirm = vi.fn();
  const target = { phase: "preview", runId: 1 } as const;
  const canvas = document.createElement("canvas");
  function show(image: HTMLCanvasElement | null, soundPending = false, needsSurfaceConfirmation = false) {
    const state = { phase: "preview", target, image, soundPending, needsSurfaceConfirmation } as const;
    flushSync(() => root.render(createElement(RecordingLayout, {
      recording: { state, actions, onConfirm, confirmed: false, available: true },
      input: { current: null }, active: false, children: null,
    })));
    const sample = host.querySelector(".recording-sample")!;
    expect(sample.getAttribute("role")).toBe(image ? "img" : null);
    expect(sample.getAttribute("aria-label")).toBe(image ? "録画する範囲の見本" : null);
    expect(sample.textContent).toBe(image ? "" : cornerHelp + zoomHelp);
    expect(sample.nextElementSibling?.textContent).toBe(!image ? "四隅の確認待ち（開始不可）"
      : soundPending ? "練習の音を準備中…" : "録画範囲をご確認ください。");
    const start = host.querySelector<HTMLButtonElement>(".btn-keycap")!;
    expect(start.disabled).toBe(!image || soundPending || needsSurfaceConfirmation);
    return start;
  }
  try {
    show(null).click();
    show(canvas);
    show(null).click();
    const start = show(canvas);
    expect(onConfirm).not.toHaveBeenCalled();
    start.click();
    expect(onConfirm).toHaveBeenCalledOnce();
    show(canvas, true).click();
    show(canvas, false, true).click();
    expect(onConfirm).toHaveBeenCalledOnce();
  } finally {
    root.unmount();
  }
});

it.each([
  ["no-preview", `練習枠の四隅を5秒以内に確認できなかったため、共有を解除しました。${cornerHelp}${zoomHelp}「録画してスタート」から選び直せます。`],
  ["not-started", `共有から60秒経過したため、共有を解除しました。「録画してスタート」から選び直せます。見本が出ていなかった場合は、${cornerHelp}`],
] as const)("共有解除の理由と選び直し方を示す（%s）", (reason, message) => {
  const state = { phase: "stopped", reason, confirmed: false, soundInterrupted: false } as const;
  expect(renderToStaticMarkup(createElement(RecordingStart, {
    recording: { state, actions }, soundOn: true, disabled: false, overtime: false,
  }))).toContain(message);
});

it.each(["stopped", "finishing", "ready"] as const)("四隅を見失った理由と次回の対処を結果の画面に示す（%s）", phase => {
  const state = { phase, reason: "lost", confirmed: true, complete: false, soundInterrupted: false } as const;
  expect(renderToStaticMarkup(createElement(RecordingResult, { recording: { state, actions } })))
    .toContain(`練習枠の四隅を1秒間確認できなかったため、録画を終了しました。次に録画するときは、${cornerHelp}`);
});

it.each([false, true])("同意の前に、共有範囲・停止・保存を見出しと箇条書きで示す（延長戦 %s）", overtime => {
  document.body.innerHTML = renderToStaticMarkup(createElement(RecordingStart, {
    recording: { state: { phase: "consent" }, actions }, soundOn: true, disabled: false, overtime,
  }));
  const dialog = document.querySelector("dialog")!;
  const sections = [...dialog.querySelectorAll("section")];
  expect(sections.map(section => section.querySelector("h3")?.textContent))
    .toEqual(["画面の共有と音声", "録画と練習の停止", "動画の保存"]);
  const [sharing, stop, save] = sections.map(section => {
    const items = section.querySelectorAll("ul > li");
    expect(items.length).toBeGreaterThanOrEqual(2);
    return [...items].map(item => item.textContent).join(" ");
  });
  expect(sharing).toMatch(/打鍵部のタブかウィンドウ.*画面全体は選ばない/);
  expect(sharing).toMatch(/共有.*すべて.*端末.*送信しません/);
  expect(sharing).toMatch(/練習枠の内側だけ.*通知.*変換候補/);
  expect(stop).toMatch(/「録画だけ停止」.*設定.*共有.*録画が止まっても.*練習は続けられます/);
  expect(stop).toMatch(/この範囲で録画してスタート.*練習終了まで.*ブラウザの「戻る」「進む」.*中止.*同じコース.*成績.*未保存の動画.*残りません/);
  expect(dialog.textContent).not.toMatch(/記録[票表]/);
  if (overtime) {
    expect(stop).toMatch(/計測中に「終了」.*結果の画面が出ます.*計測前.*出ません/);
  } else {
    expect(stop).toMatch(/練習を中断すると結果の画面は出ず.*動画も残りません/);
  }
  expect(save).toMatch(/結果の画面で「動画をダウンロード」.*閉じると未保存の動画は消えます/);
  expect(save).toMatch(/録画.*失敗.*96 MiB.*動画は残りません/);
  expect(sharing).toContain("カメラ、マイク、共有元の音は使いません。");
  const audioNote = sections[0].querySelector("li[id]")!;
  expect(audioNote.textContent).toContain("共有元の音は使いません");
  expect(dialog.querySelector("input")?.getAttribute("aria-describedby")).toContain(audioNote.id);
  expect(dialog.querySelector("input")?.checked).toBe(false);
  expect(dialog.querySelector("footer")?.textContent).toContain("同意して共有範囲を選ぶ");
  expect(dialog.querySelector(".settings-body + footer")).toBeTruthy();
});

it.each(["finishing", "ready"] as const)("結果の画面（%s）と利用案内で、ページ内リンクや履歴移動でも動画が消えると伝える", phase => {
  const state = { phase, reason: "timeout", complete: true, soundInterrupted: false } as const;
  const result = renderToStaticMarkup(createElement(RecordingResult, { recording: { state, actions } }));
  for (const text of [result, readFileSync("README.md", "utf8")]) {
    expect(text).toContain("結果の画面を閉じるか次の練習に進むと、このページの動画は消えます。");
    expect(text).toContain("ページ内リンクで移動しても、ブラウザの「戻る」「進む」を使っても消えます。");
  }
});

it("録画を試せるときだけ共有範囲と入力の映り込みをプライバシー説明に追加する", () => {
  const check = vi.spyOn(availability, "recordingMimeType").mockReturnValue(null);
  const policy = () => renderToStaticMarkup(createElement(PrivacyPage));
  expect(policy()).not.toContain("練習画面の録画");
  check.mockReturnValue("video/webm");
  expect(policy()).toContain("練習画面の録画（ローカル試験のみ）");
  expect(policy()).toContain("選んだ範囲全体の映像");
  expect(policy()).toContain("結果の画面で「動画をダウンロード」を押したときだけ");
  expect(policy()).toContain("ダウンロードした動画には入力の経過が残り");
});
