// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { visibleText } from "../lib/visible-text.test-helper";
import * as audio from "../training/cheer-voices";
import { lines } from "../training/cheers";
import { useEnduranceCheers } from "./EnduranceCheers";
import EndurancePractice from "./EndurancePractice";
import { readEnduranceCheers, saveEnduranceCheers } from "./endurance-storage";

let root: Root;
let host: HTMLDivElement;
let cheers: ReturnType<typeof useEnduranceCheers>;
let run: ReturnType<typeof cheers.createSchedule>;
const played: { clip: HTMLMediaElement; src: string }[] = [];
const pause = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(audio, "voices", "get").mockReturnValue(["A", "B"].map(id => ({
    id, name: id, clips: new Map(lines.map(line => [line.id, id + "/" + line.id + ".mp3"])),
  })));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (this: HTMLMediaElement) {
    vi.spyOn(this, "paused", "get").mockReturnValue(false);
    vi.spyOn(this, "readyState", "get").mockReturnValue(HTMLMediaElement.HAVE_ENOUGH_DATA);
    played.push({ clip: this, src: this.getAttribute("src")! });
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(pause);
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  saveEnduranceCheers({ cheer: true, cheerStyle: "heckle", cheerGapSec: 7, time: true, voiceId: "A" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  function Panel() {
    cheers = useEnduranceCheers();
    return cheers.resultText
      ? createElement("p", null, cheers.resultText)
      : createElement("dialog", null, cheers.settings.children);
  }
  act(() => root.render(createElement(Panel)));
  run = cheers.createSchedule(180);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  sessionStorage.clear();
  played.length = 0;
  pause.mockClear();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function press(hit: boolean, ms: number, count = 1) {
  act(() => {
    for (let n = 0; n < count; n++) cheers.strike(run, hit, ms, 180 - Math.floor(ms / 1000));
  });
}

function click(title: string) {
  const button = Array.from(host.querySelectorAll("button")).find(node => node.textContent === title);
  expect(button, title).toBeDefined();
  act(() => button!.click());
  act(() => cheers.tick(run, 179));
}

const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
const clock = () => host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow");

async function startThreeMinutePractice() {
  vi.useFakeTimers();
  vi.stubEnv("ANONYMOUS_USAGE", "");
  act(() => root.render(createElement(EndurancePractice)));
  const threeMinutes = Array.from(host.querySelectorAll<HTMLButtonElement>(".endurance-times button"))
    .find(b => b.textContent === "3分")!;
  act(() => threeMinutes.click());
  act(() => host.querySelector<HTMLButtonElement>(".exercise-start")!.click());
  await advance(3000);
  expect(clock()).toBe("180");
  expect(visibleText(host)).not.toContain("あと2分です！");
}

it("耐久練習で打鍵しなくても残り2分の案内を一度だけ表示して読み上げる", async () => {
  await startThreeMinutePractice();
  const notice = () => host.querySelector(".exercise-status [role=status]");
  await advance(59_999);
  expect(clock()).toBe("121");
  expect(notice()?.textContent).toBe("");
  expect(played).toHaveLength(0);
  await advance(1);
  expect(clock()).toBe("120");
  const status = notice();
  expect(status?.textContent).toBe("あと2分です！");
  expect(status && visibleText(status)).toBe("あと2分です！");
  expect(played.map(p => p.src)).toEqual(["A/time-120.mp3"]);
  await advance(3000);
  expect(notice()?.textContent).toBe("");
  const { clip } = played[0];
  expect(clip.getAttribute("src")).toBe("A/time-120.mp3");
  expect(pause).not.toHaveBeenCalled();
  act(() => root.render(null));
  expect(pause.mock.contexts).toEqual([clip]);
  expect(clip.hasAttribute("src")).toBe(false);
  vi.advanceTimersToNextFrame();
  expect(vi.getTimerCount()).toBe(0);
  await advance(60_000);
  expect(played).toHaveLength(1);
});

it("耐久練習で打鍵せず時間切れになると、残り30秒の案内を止めて結果の声は流さない", async ({ onTestFinished }) => {
  if (!HTMLElement.prototype.scrollIntoView) {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    onTestFinished(() => { Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView"); });
  }
  await startThreeMinutePractice();
  const shownAt: number[] = [];
  const advanceSecond = async () => {
    await advance(1000);
    const count = visibleText(host).match(/あと2分です！/g)?.length ?? 0;
    for (let i = 0; i < count; i++) shownAt.push(Number(clock()));
  };
  for (let left = 179; left >= 30; left--) await advanceSecond();
  expect(clock()).toBe("30");
  expect(played.at(-1)?.src).toBe("A/time-30.mp3");
  const { clip } = played.at(-1)!;
  const announcementCount = played.length;
  for (let left = 29; left >= 1; left--) await advanceSecond();
  await advance(999);
  expect(clock()).toBe("1");
  expect(visibleText(host)).not.toContain("あと2分です！");
  expect(clip.getAttribute("src")).toBe("A/time-30.mp3");
  expect(pause.mock.contexts).not.toContain(clip);

  await advance(1);
  expect(host.querySelector(".endurance-result h2")?.textContent).toBe("3分完走");
  expect(visibleText(host)).not.toContain("あと2分です！");
  expect(host.textContent).toContain("打鍵がなかったため、完走記録は更新していません。");
  expect(pause.mock.contexts).toContain(clip);
  expect(clip.hasAttribute("src")).toBe(false);
  await advance(3000);
  expect(shownAt).toEqual([120, 119, 118]);
  expect(played.filter(p => p.src === "A/time-120.mp3")).toHaveLength(1);
  expect(played).toHaveLength(announcementCount);
  expect(vi.getTimerCount()).toBe(0);
});

it("ペースを変えると文字と声に反映し、応援をオフにしても選んだペースを覚える", () => {
  const selected = () => host.querySelector(".cheer-pace [aria-pressed=true]")?.textContent;
  expect(selected()).toBe("普通");
  expect(host.querySelector(".cheer-pace")?.textContent).not.toContain("秒");
  click("ふつう");
  click("頻繁");
  expect(readEnduranceCheers(audio.voices).cheerGapSec).toBe(4);
  press(true, 4000, 4);
  expect(cheers.cue).toBeUndefined();
  expect(played).toHaveLength(0);
  press(true, 4050);
  expect(cheers.cue?.text).toBeTruthy();
  expect(played).toHaveLength(1);
  click("まれ");
  expect(cheers.cue).toBeUndefined();
  expect(pause).toHaveBeenCalledOnce();
  press(true, 14_049);
  expect(cheers.cue).toBeUndefined();
  press(true, 14_050);
  expect(cheers.cue?.text).toBeTruthy();
  expect(played).toHaveLength(2);
  click("応援");
  expect(host.querySelector(".cheer-pace")).toBeNull();
  expect(readEnduranceCheers(audio.voices)).toEqual({
    cheer: false, cheerStyle: "normal", cheerGapSec: 10, time: true, voiceId: "A",
  });
  click("応援");
  expect(selected()).toBe("まれ");
  click("普通");
  expect(readEnduranceCheers(audio.voices).cheerGapSec).toBe(7);
});

it("練習中にペースを保存できなくても選択を保ち、次の変更で保存する", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  click("まれ");
  expect(cheers.settings.storageError).toBe(true);
  expect(cheers.options.cheerGapSec).toBe(10);
  expect(readEnduranceCheers(audio.voices).cheerGapSec).toBe(7);
  click("ふつう");
  expect(cheers.settings.storageError).toBe(false);
  expect(readEnduranceCheers(audio.voices)).toMatchObject({ cheerGapSec: 10, cheerStyle: "normal" });
});

it("ペースの変更でヤジや立て直しの判定はリセットしない", () => {
  press(false, 1000, 2);
  click("まれ");
  press(false, 1100);
  expect(played[0].src).toMatch(/^A\/heckle-/);
  click("頻繁");
  press(true, 4099, 3);
  expect(played).toHaveLength(1);
  press(true, 4100);
  expect(played[1].src).toMatch(/^A\/comeback-/);
});

it.each([false, true])("案内の3秒後に応援を表示し、まだ案内を読んでいれば文字だけにする（再生中 %s）", async speaking => {
  click("ふつう");
  click("頻繁");
  act(() => cheers.tick(run, 30));
  await act(async () => {});
  const announcement = played[0].clip;
  expect(cheers.cue?.text).toBe("あと30秒です！");
  if (!speaking) announcement.dispatchEvent(new Event("ended"));
  press(true, 152_999, 6);
  expect(cheers.cue?.text).toBe("あと30秒です！");
  press(true, 153_000);
  expect(cheers.cue?.praise).toBe(true);
  expect(pause).not.toHaveBeenCalled();
  expect(played).toHaveLength(speaking ? 1 : 2);
  if (speaking) {
    press(false, 153_100);
    expect(cheers.cue).toBeUndefined();
    expect(pause).not.toHaveBeenCalled();
    announcement.dispatchEvent(new Event("ended"));
    expect(played).toHaveLength(1);
    press(true, 157_000, 5);
    expect(played).toHaveLength(2);
  }
});

it.each(["paused", "ended", "seeking", "playbackRate=0"] as const)("案内が%sなら、終了イベントを待たずに次の応援を読む", async state => {
  click("ふつう");
  act(() => cheers.tick(run, 30));
  await act(async () => {});
  if (state === "playbackRate=0") vi.spyOn(played[0].clip, "playbackRate", "get").mockReturnValue(0);
  else vi.spyOn(played[0].clip, state, "get").mockReturnValue(true);
  press(true, 153_000, 5);
  expect(played).toHaveLength(2);
  expect(played[1].src).toMatch(/^A\/(good|great)-/);
});

it.each([
  { resumed: false, notified: false }, { resumed: false, notified: true },
  { resumed: true, notified: false }, { resumed: true, notified: true },
])("音声イベントの前後とも、案内の再開時だけ声を譲る（再開 $resumed、通知済み $notified）", async ({ resumed, notified }) => {
  click("ふつう");
  act(() => cheers.tick(run, 30));
  await act(async () => {});
  const announcement = played[0].clip;
  const ready = vi.spyOn(announcement, "readyState", "get");
  ready.mockReturnValue(HTMLMediaElement.HAVE_CURRENT_DATA);
  if (notified || resumed) announcement.dispatchEvent(new Event("waiting"));
  if (resumed) {
    ready.mockReturnValue(HTMLMediaElement.HAVE_FUTURE_DATA);
    if (notified) announcement.dispatchEvent(new Event("playing"));
  }
  press(true, 153_000, 5);
  expect(cheers.cue?.praise).toBe(true);
  expect(played).toHaveLength(resumed ? 1 : 2);
  expect(pause).toHaveBeenCalledTimes(resumed ? 0 : 1);
});

it("案内を読み終える前にヤジが出ても、案内を止めず、ヤジの声を後から流さない", async () => {
  act(() => cheers.tick(run, 30));
  await act(async () => {});
  press(false, 152_999, 2);
  press(false, 153_000);
  expect(lines.some(line => line.kind === "heckle" && line.text === cheers.cue?.text)).toBe(true);
  expect(pause).not.toHaveBeenCalled();
  expect(played).toHaveLength(1);
  played[0].clip.dispatchEvent(new Event("ended"));
  expect(played).toHaveLength(1);
  press(true, 156_000, 3);
  expect(played[1].src).toMatch(/^A\/comeback-/);
});

it("話者変更は連続ミスと立て直し待ちを保ち、ミスすると称賛を取り消す", async () => {
  press(false, 1000, 2);
  click("B");
  press(false, 1100);
  expect(played[0].src).toMatch(/^B\/heckle-/);
  click("A");
  expect(cheers.cue).toBeUndefined();
  expect(pause).toHaveBeenCalledOnce();
  press(true, 4100, 3);
  expect(played[1].src).toMatch(/^A\/comeback-/);
  await act(async () => {});
  expect(cheers.cue?.praise).toBe(true);
  press(false, 4200);
  expect(cheers.cue).toBeUndefined();
  expect(pause).toHaveBeenCalledTimes(2);
});

it("打鍵しない間の応援オフとスタイル変更でも連続ミスをリセットする", () => {
  press(false, 1000, 2);
  click("ふつう");
  click("ヤジあり");
  press(false, 1100, 2);
  click("応援");
  expect(readEnduranceCheers(audio.voices)).toMatchObject({ cheer: false, cheerStyle: "heckle", voiceId: "A" });
  expect(host.textContent).toContain("文字や声で応援。「ヤジあり」も選べます。");
  expect(host.querySelector(".cheer-style")).toBeNull();
  click("Aを試聴");
  expect(played[0].src).toBe("A/done-5.mp3");
  click("応援");
  press(false, 1200, 2);
  expect(cheers.cue).toBeUndefined();
  press(false, 1300);
  expect(played[1].src).toMatch(/^A\/heckle-/);
});

it.each([90, 30])("お知らせオフでも残り%d秒の応援は直後のミスで途切れない", async left => {
  click("残り時間のお知らせ");
  act(() => cheers.tick(run, left));
  await act(async () => {});
  const cue = cheers.cue;
  expect(cue?.text).toBeTruthy();
  expect(played).toHaveLength(1);
  press(false, (180 - left) * 1000 + 100);
  expect(cheers.cue).toEqual(cue);
  expect(pause).not.toHaveBeenCalled();
});

it("設定中に過ぎた案内とヤジは捨て、時間切れなら試聴を止めて結果に移ってから読む", () => {
  const dialog = host.querySelector("dialog")!;
  dialog.open = true;
  press(false, 1000, 3);
  act(() => cheers.tick(run, 120));
  dialog.open = false;
  act(() => cheers.tick(run, 120));
  press(true, 69_000, 3);
  expect(played).toHaveLength(0);
  dialog.open = true;
  click("Aを試聴");
  expect(played[0].src).toBe("A/heckle-0.mp3");
  act(() => cheers.finish(run.finish(3, 3, cheers.options)));
  expect(cheers.resultText).toBeTruthy();
  expect(dialog.isConnected).toBe(false);
  expect(played).toHaveLength(2);
  expect(played[1].src).toMatch(/^A\/done-/);
  expect(pause).toHaveBeenCalledOnce();
});

it("非表示のまま完走すると結果は文字だけで、復帰後も再生しない", () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  act(() => cheers.finish(run.finish(1, 0, cheers.options)));
  hidden.mockReturnValue(false);
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(cheers.resultText).toBeTruthy();
  expect(played).toHaveLength(0);
});

it.each(["終了", "再挑戦", "非表示"])("結果の文字をすぐ出し、再生中の声に結果の声を重ねない（%s）", async action => {
  press(false, 174_999, 3);
  await act(async () => {});
  const clip = played[0].clip;
  act(() => cheers.finish(run.finish(1, 3, cheers.options)));
  expect(cheers.resultText).toBeTruthy();
  expect(played).toHaveLength(1);
  expect(pause).not.toHaveBeenCalled();
  if (action === "再挑戦") act(() => cheers.reset());
  if (action === "非表示") {
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  }
  clip.dispatchEvent(new Event("ended"));
  expect(played).toHaveLength(action === "終了" ? 2 : 1);
  if (action === "終了") expect(played[1].src).toMatch(/^A\/done-/);
  if (action === "再挑戦") expect(cheers.resultText).toBeUndefined();
});

it("再挑戦では抽選履歴だけを引き継ぐ", () => {
  const seen = new Set<string>();
  for (let attempt = 0; attempt < 24; attempt++) {
    act(() => cheers.reset());
    run = cheers.createSchedule(180);
    press(false, 1, 2);
    expect(cheers.cue).toBeUndefined();
    press(false, 2);
    seen.add(cheers.cue!.text);
  }
  expect(seen.size).toBe(24);
});
