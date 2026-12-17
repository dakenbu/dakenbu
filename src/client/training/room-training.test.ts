import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RoomMemberInfo } from "../../shared/types";
import { physicalKey, shiftLegend } from "../../shared/training-keyboard";
import { KeyboardDiagram, keyHint } from "./KeyboardDiagram";
import { fresh, listenForOptOut, readProgress, saveLayout, saveProgress } from "./progress";
import { TrainingShare } from "./TrainingShare";
import TrainingPage from "./TrainingPage";

const member: RoomMemberInfo = {
  id: "member-a", nickname: "部員A", linkedUserId: null,
  training: { passes: [], bestGrade: null, notification: { provider: "slack", target: "target-a" } },
};

function setup() {
  const data = new Map<string, string>();
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    history: { state: null },
    localStorage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    },
  }));
  return data;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("room and private training", () => {
  it("separates room progress, restores passes and shares only the keyboard preference", () => {
    const data = setup();
    const personal = { ...fresh(), guide: false, completed: ["intro", "middle"] };
    saveProgress(personal);
    const linked = { ...fresh(), notifyTarget: "target-a", completed: ["intro"], resume: "middle" };
    saveProgress(linked, member.id);
    saveLayout("us");
    expect(readProgress()).toEqual({ ...personal, layout: "us" });
    expect(readProgress(member)).toEqual({ ...linked, layout: "us" });
    expect(readProgress({ ...member, id: "member-b" })).toEqual({ ...fresh(), layout: "us" });
    for (const notification of [null, { provider: "slack" as const, target: "another-installation" }]) {
      expect(readProgress({ ...member, training: { ...member.training, notification } }).notifyTarget).toBeUndefined();
    }
    const earned = { ...member, training: {
      ...member.training, bestGrade: 4, passes: [
        { examId: "test4", guided: true }, { examId: "test5", guided: false }, { examId: "removed", guided: false },
      ],
    } };
    expect(readProgress(earned)).toMatchObject({ resume: "ei", exams: { test4: ["guided"], test5: ["solo"] } });
    saveProgress(null, member.id);
    expect(readProgress(earned)).toMatchObject({ resume: "ei", completed: [], layout: "us" });
    expect(readProgress(earned).notifyTarget).toBeUndefined();
    expect(readProgress().completed).toEqual(personal.completed);
    expect(JSON.stringify([...data])).not.toMatch(/部員A|target-a/);
  });

  it("shows the layout before the first Space and offers an unchecked, member-only notification choice", () => {
    setup();
    const solo = renderToStaticMarkup(createElement(TrainingPage, {}));
    expect(solo).toContain('type="range"');
    expect(solo).toContain('aria-label="キーボード配列"');
    expect(solo).toContain('aria-valuetext="日本語 JIS"');
    expect(solo).toContain("Shift + 2");
    expect(solo).not.toContain("drill-room-info");
    expect(solo.indexOf("英語 US")).toBeLessThan(solo.indexOf("仮入部を始める"));
    expect(solo).not.toContain("初合格を");
    const room = { name: "研究室", slug: "lab", anonymousToken: "member-secret", member, returnTo: "/r/lab?packId=A" };
    saveLayout("us");
    const linked = renderToStaticMarkup(createElement(TrainingPage, { room }));
    expect(linked).toContain('aria-valuetext="英語 US"');
    expect(linked).toContain("研究室");
    expect(linked).toContain("部員A");
    expect(linked).toContain("初合格を");
    expect(linked).toContain('aria-describedby="drill-room-info"');
    expect(linked).toContain('id="drill-room-info"');
    expect(linked).toContain("初合格の通知はオフです");
    expect(linked.split("初合格を")[0]).not.toContain("checked=");
    expect(linked).toContain('href="/r/lab?packId=A"');
    expect(linked).not.toMatch(/member-secret|target-a|x.com\/intent/);
  });

  it("revokes a choice when another tab turns off notifications or clears the browser history", () => {
    const data = setup();
    const notify = (key: string | null) => window.dispatchEvent(Object.assign(new Event("storage"), { key }));
    const revoke = vi.fn();
    const off = listenForOptOut(member.id, "target-a", revoke);
    saveProgress({ ...fresh(), notifyTarget: "target-a" }, member.id);
    const [key] = data.keys();
    notify(key);
    saveProgress(fresh(), member.id);
    notify("another-member");
    expect(revoke).not.toHaveBeenCalled();
    notify(key);
    expect(revoke).toHaveBeenCalledOnce();
    data.clear();
    notify(null);
    expect(revoke).toHaveBeenCalledTimes(2);
    off();
    notify(key);
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it("uses the selected physical key, Shift and legend on both layouts", () => {
    for (const layout of ["jis", "us"] as const) {
      for (const value of ["+", "=", "!", "?", "%"]) {
        const key = physicalKey(value, layout);
        if (key.shift) expect(shiftLegend(key.key, layout)).toBe(value);
        const html = renderToStaticMarkup(createElement(KeyboardDiagram, { layout, active: value, keys: "x+1=2" }));
        expect(html).toMatch(new RegExp('class="lit"[^>]*>' + key.key + "</kbd>"));
        expect(html.includes(' held"')).toBe(key.shift);
        expect(keyHint(value, layout).includes("Shift")).toBe(key.shift);
      }
    }
    expect(shiftLegend("2", "jis")).toBe('"');
    expect(shiftLegend("2", "us")).toBe("@");
  });

  it("opens a manual X draft with a public training URL, independent of room and official X settings", () => {
    vi.stubEnv("VITE_X_ACCOUNT", "");
    vi.stubEnv("APP_URL", "https://public.example");
    vi.stubGlobal("location", new URL("https://private.example/r/lab/training?packId=secret"));
    const share = (examId: string, guided: boolean) =>
      renderToStaticMarkup(createElement(TrainingShare, { examId, guided }));
    expect(share("intro", true)).toBe("");
    expect(share("middle", true)).toBe("");
    for (const guided of [true, false]) {
      const html = share("test5", guided);
      expect(html).toContain('rel="noopener noreferrer"');
      const intent = new URL(html.match(/href="([^"]+)"/)![1]);
      expect(intent.origin + intent.pathname).toBe("https://x.com/intent/tweet");
      const text = intent.searchParams.get("text")!;
      expect(text).toContain("5級");
      expect(text).toContain(guided ? "ガイドあり" : "ガイドなし");
      expect(text).toContain("#打鍵部");
      expect(text).toContain("https://public.example/training");
      expect(text).not.toMatch(/private|secret|\/r\/|packId/);
    }
  });
});
