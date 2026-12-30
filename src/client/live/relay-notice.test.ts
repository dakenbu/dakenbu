// @vitest-environment jsdom
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { GroupStartCue } from "../components/TypingGame";
import { RoomClock } from "./clock";
import { RelaySignal, WaitingNotice } from "./RelayNotice";
import { dismissals, listenForDismissals, noticeKey, noticeSeconds, type RunnerNotice } from "./relay-notice";

it.each([[10001, 0], [10000, 10], [7000, 7], [3001, 4], [3000, 0], [0, 0], [-1, 0]])(
  "shows the runner notice at %i ms only inside the preview window", (ms, seconds) => {
    expect(noticeSeconds(ms)).toBe(seconds);
  });

it("keeps counting down when a faster ping cancels the first millisecond of progress", () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  const digit = () => document.querySelector("[data-relay-seconds]")?.textContent;
  try {
    const base = 1_700_000_000_000;
    const clock = new RoomClock();
    vi.advanceTimersByTime(10000);
    for (const t of [100, 3000, 7000]) clock.measure(t - 20, base + t - 10, t);
    const now = () => Math.max(clock.now(), clock.lowerBound());
    const initial = now();
    const runner: RunnerNotice = { id: "ping", team: "blue", leg: 2, teamSize: 2, name: "選手", startsAt: initial + 4001 };
    window.setTimeout(() => clock.measure(9985, base + 9992, 10001), 1);
    act(() => root.render(createElement(WaitingNotice, { owner: {}, runner, now })));
    expect(digit()).toBe("5");
    advance(1);
    expect(now()).toBe(initial);
    advance(1);
    expect(digit()).toBe("4");
    advance(999);
    expect(digit()).toBe("4");
    advance(1);
    expect(document.querySelector("[data-relay-notice]")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(["full", "bar", "reduced", "reduced-bar", "late", "unpainted", "same-frame", "remount"].flatMap(mode =>
  [0, 850, 1000, 1100].map(delay => ({ mode, delay }))))("hands off one digit from $mode after $delay ms", async ({ mode, delay }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: mode.startsWith("reduced") }));
  const owner = {};
  const runner = { id: "race", leg: 2, teamSize: 2, name: "次の白", team: "white" as const, startsAt: 63000 };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const animate = vi.fn(() => ({ cancel: vi.fn() }));
  const previous = HTMLElement.prototype.animate;
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const size = this.matches(".start-countdown") ? 96 : this.closest("[data-relay-notice=bar]") ? 48 : 192;
    return new DOMRect(20, 30, size, size);
  });
  try {
    const now = () => mode === "late" ? 60000 : mode === "unpainted" ? 59999 : 59970;
    const preview = () => act(() => root.render(createElement(StrictMode, {},
      createElement(WaitingNotice, { owner, runner, now }))));
    preview();
    const panel = document.querySelector("[data-relay-notice]");
    if (mode === "late") expect(panel).toBeNull();
    else expect(panel?.textContent).toContain("第2区（アンカー）");
    if (mode.endsWith("bar")) {
      act(() => panel!.querySelector("button")!.click());
      if (mode === "bar") expect(animate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ duration: 370 }));
      else expect(animate).not.toHaveBeenCalled();
      animate.mockClear();
    }
    if (mode !== "unpainted") act(() => vi.advanceTimersToNextFrame());
    if (mode !== "same-frame") act(() => vi.advanceTimersByTime(1));
    if (mode === "remount") {
      act(() => root.render(null));
      preview();
    }
    const signal = (seconds: number) => act(async () => root.render(createElement("div", {},
      createElement("div", { className: "stage-cue" }, createElement(RelaySignal, {
        owner, runner, now: () => 60000 + delay, seconds, cue: createElement(GroupStartCue, { seconds, count: 2 }),
      })), createElement("p", { "data-start-hint": "" }, "半角英数に切り替えてください"))));
    await signal(delay >= 1000 ? 2 : 3);
    expect(document.querySelector("[data-relay-notice]")).toBeNull();
    expect(document.querySelectorAll(".start-countdown")).toHaveLength(1);
    if (delay >= 1000 || ["late", "unpainted", "same-frame"].includes(mode) || mode.startsWith("reduced")) expect(animate).not.toHaveBeenCalled();
    else {
      expect(animate.mock.contexts[0]).toBe(document.querySelector(".start-countdown"));
      expect(animate).toHaveBeenCalledWith([
        { transform: expect.stringContaining(mode === "bar" ? "scale(0.5,0.5)" : "scale(2,2)") },
        { transform: "none" },
      ], expect.objectContaining({ duration: 520 }));
      expect(animate.mock.contexts[1]).toBe(document.querySelector("[data-start-hint]"));
      expect(animate).toHaveBeenCalledWith(expect.anything(), { delay: 520, duration: 150, fill: "backwards" });
      await signal(2);
      expect(document.querySelectorAll(".start-countdown")).toHaveLength(1);
      expect(document.querySelector(".start-countdown")?.textContent).toContain("2");
      expect(animate).toHaveBeenCalledTimes(2);
      for (const animation of animate.mock.results) expect(animation.value.cancel).not.toHaveBeenCalled();
    }
  } finally {
    act(() => root.unmount());
    host.remove();
    sessionStorage.clear();
    localStorage.clear();
    if (previous) Object.defineProperty(HTMLElement.prototype, "animate", {value:previous});
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(["both", "local only", "neither"].flatMap(available =>
  [0, 8000, -8000].map(jump => ({ available, jump }))))(
  "keeps dismissal scoped to the transferred slot ($available, clock shift $jump ms)", ({ available, jump }) => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  vi.stubGlobal("BroadcastChannel", undefined);
  const original = {};
  const destination = {};
  const runner: RunnerNotice = { id: "match", leg: 2, teamSize: 3, name: "次の白", team: "white" as const, startsAt: 63000 };
  let serverTime = 54000;
  const now = () => serverTime;
  const show = (owner: object, change: Partial<typeof runner> = {}) => {
    act(() => root.render(createElement(WaitingNotice, { owner, runner: { ...runner, ...change }, now })));
    return document.querySelector("[data-relay-notice]")?.getAttribute("data-relay-notice");
  };
  try {
    if (available === "local only") {
      vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new DOMException("", "SecurityError"); });
    }
    if (available === "neither") {
      const deny = () => { throw new Error("disabled"); };
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(deny);
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(deny);
    }
    expect(show(destination)).toBe("full");
    act(() => root.render(null));
    expect(show(original)).toBe("full");
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    act(() => root.render(null));
    expect(show(original)).toBe("bar");
    act(() => root.render(null));
    vi.advanceTimersByTime(3000);
    serverTime += 3000;
    vi.setSystemTime(Date.now() + jump);
    expect(show(destination)).toBe(available === "neither" ? "full" : "bar");
    if (available !== "neither") expect(localStorage.getItem("relay-notice:" + noticeKey(runner))).toBe("1");
    expect(JSON.stringify(localStorage)).not.toContain(runner.name);
    expect(show(destination, { id: "other" })).toBe("full");
    expect(show(destination, { team: "blue" })).toBe("full");
    expect(show(destination, { leg: 3 })).toBe("full");
    expect(show(destination, { startsAt: 63001 })).toBe("full");
    act(() => root.render(null));
    vi.advanceTimersByTime(7000);
    expect(localStorage.length).toBe(0);
    if (available === "both") expect(sessionStorage.length).toBe(0);
    expect(show({})).toBe("full");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each([8000, -8000])("waits 50 ms for the slot despite a wall clock shift of %i ms", jump => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("BroadcastChannel", class { postMessage() {} close() {} });
  const root = createRoot(document.createElement("div"));
  const owner = {};
  const runner: RunnerNotice = { id: "check", leg: 1, teamSize: 2, name: "白", team: "white", startsAt: 9000 };
  const stop = listenForDismissals(owner)!;
  try {
    dismissals.get(owner)!.check(noticeKey(runner));
    vi.advanceTimersByTime(10);
    vi.setSystemTime(Date.now() + jump);
    act(() => root.render(createElement(WaitingNotice, { owner, runner, now: () => performance.now() })));
    act(() => { vi.advanceTimersByTime(39); });
    expect(document.querySelector("[data-relay-notice]")).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(document.querySelector("[data-relay-notice=full]")).toBeTruthy();
  } finally {
    act(() => root.unmount());
    stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

function mockChannels() {
  const channels = new Set<Channel>();
  const messages: unknown[] = [];
  class Channel {
    onmessage?: (event: MessageEvent) => void;
    constructor(readonly name: string) { channels.add(this); }
    close() { channels.delete(this); }
    postMessage(data: unknown) {
      messages.push(data);
      for (const peer of channels) if (peer !== this && this.name === peer.name) {
        window.setTimeout(() => peer.onmessage?.(new MessageEvent("message", { data })), 1);
      }
    }
  }
  vi.stubGlobal("BroadcastChannel", Channel);
  return { channels, messages };
}

it.each([
  { scenario: "room delayed seat", first: "C", check: true },
  { scenario: "room host anchor waiting", first: "C", check: true },
  { scenario: "tournament C first", first: "C", check: false },
  { scenario: "tournament B first", first: "B", check: false },
])("shares at startup before B knows its seat ($scenario)", ({ scenario, first, check }) => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { channels, messages } = mockChannels();
  const root = createRoot(document.createElement("div"));
  const runner: RunnerNotice = { id: "race", team: "blue", leg: 3, teamSize: 3, name: "選手", startsAt: 126000 };
  const key = noticeKey(runner);
  const b = {}, c = {};
  const inherited = sessionStorage, empty = localStorage;
  try {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new DOMException("", "SecurityError"); });
    const storage = vi.spyOn(window, "sessionStorage", "get").mockReturnValue(empty);
    const startB = () => {
      inherited.setItem("relay-notice:" + key, "1");
      storage.mockReturnValue(inherited);
      const stop = listenForDismissals(b, true)!;
      storage.mockReturnValue(empty);
      return stop;
    };
    if (first === "B") {
      const stop = startB();
      stop(); // Only a reply to C's later global query can reach C.
    }
    const stopC = listenForDismissals(c, true)!;
    if (check) dismissals.get(c)!.check(key);
    vi.advanceTimersByTime(60); // C's initial queries have already finished.
    const stopB = first === "C" ? startB() : undefined;
    const expires = performance.now() + 10000;
    if (scenario === "room delayed seat") window.setTimeout(() => dismissals.get(b)!.check(key), 650);
    vi.advanceTimersByTime(140);
    act(() => root.render(createElement(WaitingNotice, { owner: c, runner, now: () => 117000 })));
    expect(document.querySelector("[data-relay-notice]")?.getAttribute("data-relay-notice")).toBe("bar");
    storage.mockReturnValue(inherited);
    act(() => vi.advanceTimersByTime(510));
    const flag = { key, dismissed: true };
    expect(messages).toEqual(first === "B" ? [null, flag, null, flag] : [null, ...(check ? [{ key }] : []), null, flag]);
    if (stopB) expect(dismissals.get(b)!.slots.get(key)).toBe(expires);
    stopB?.();
    act(() => root.render(null));
    stopC();
    vi.advanceTimersByTime(10000);
    expect(channels.size).toBe(0);
    expect(inherited.length).toBe(0);
  } finally {
    act(() => root.unmount());
    vi.restoreAllMocks();
    sessionStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("reads only canonical inherited flags once and skips storage errors", () => {
  vi.useFakeTimers();
  const { messages, channels } = mockChannels();
  const key = noticeKey({ id: "race", startsAt: 10000, team: "blue", leg: 1 });
  const prefix = "relay-notice:";
  const bad = ["unrelated", "broken", prefix + "{", prefix + key + " ", prefix + '["race",1,"other",1]',
    prefix + '["race",1,"blue",0]', prefix + '["race","1","blue",1]', prefix + '["race",1,"blue",1,2]'];
  try {
    for (const name of bad) sessionStorage.setItem(name, "1");
    const unreadable = prefix + '["race",2,"blue",1]';
    sessionStorage.setItem(unreadable, "1");
    sessionStorage.setItem(prefix + '["race",3,"blue",1]', "0");
    sessionStorage.setItem(prefix + key, "1");
    vi.spyOn(Storage.prototype, "key").mockImplementationOnce(() => { throw new DOMException(); });
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => { throw new DOMException(); });
    const stop = listenForDismissals({}, true)!;
    expect(messages).toEqual([null, { key, dismissed: true }]);
    expect(get.mock.calls.flat()).toEqual([unreadable, prefix + '["race",3,"blue",1]', prefix + key]);
    stop();
    vi.advanceTimersByTime(10000);
    expect(channels.size).toBe(0);
    expect(sessionStorage.getItem(prefix + key)).toBeNull();
    vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new DOMException(); });
    listenForDismissals({}, true)!();
    expect(channels.size).toBe(0);
  } finally {
    vi.restoreAllMocks();
    sessionStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(["B first", "C first", "B listening before seat data"])(
  "shares an inherited dismissal without mounting B's panel (%s)", order => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const { channels } = mockChannels();
    const root = createRoot(document.createElement("div"));
    const runner: RunnerNotice = { id: "race", leg: 2, teamSize: 3, name: "選手", team: "blue", startsAt: 63000 };
    const key = noticeKey(runner);
    const b = {}, c = {};
    const show = (change: Partial<RunnerNotice> = {}) => {
      act(() => root.render(createElement(WaitingNotice, { owner: c, runner: { ...runner, ...change }, now: () => 54000 })));
      return document.querySelector("[data-relay-notice]")?.getAttribute("data-relay-notice");
    };
    let stopB: (() => void) | undefined;
    const empty = localStorage;
    try {
      vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new DOMException("", "SecurityError"); });
      // A has closed. Only B inherited its session entry. C uses an empty store.
      const inherited = sessionStorage;
      inherited.setItem("relay-notice:" + key, "1");
      const storage = vi.spyOn(window, "sessionStorage", "get");
      if (order !== "C first") stopB = listenForDismissals(b, true)!;
      if (order === "B first") dismissals.get(b)!.check(key);
      storage.mockReturnValue(empty);
      const stopC = listenForDismissals(c, true)!;
      dismissals.get(c)!.check(key);
      if (order === "C first") vi.advanceTimersByTime(60);
      storage.mockReturnValue(inherited);
      if (order === "C first") {
        stopB = listenForDismissals(b, true)!;
        dismissals.get(b)!.check(key);
      }
      vi.advanceTimersByTime(60);
      expect(document.querySelector("[data-relay-notice]")).toBeNull();
      const others: Partial<RunnerNotice>[] = [{ id: "another" }, { team: "white" }, { leg: 3 }, { startsAt: 63001 }];
      storage.mockReturnValue(empty);
      for (const change of others) dismissals.get(c)!.check(noticeKey({ ...runner, ...change }));
      storage.mockReturnValue(inherited);
      vi.advanceTimersByTime(60);
      storage.mockReturnValue(empty);
      expect(show()).toBe("bar");
      for (const change of others) expect(show(change)).toBe("full");
      act(() => root.render(null));
      stopB!();
      stopC();
      storage.mockReturnValue(inherited);
      // B's cleanup must run before the later timer installed by C's panel.
      vi.advanceTimersByTime(9950);
      expect(inherited.getItem("relay-notice:" + key)).toBeNull();
      expect(channels.size).toBe(0);
    } finally {
      act(() => root.unmount());
      vi.restoreAllMocks();
      sessionStorage.clear();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

it.each(["before", "after"])("shares an inherited bar with a duplicate listening %s restoration", order => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockChannels();
  const root = createRoot(document.createElement("div"));
  const runner: RunnerNotice = { id:"inherited", leg:1, teamSize:2, name:"選手", team:"white", startsAt:10000 };
  const key = noticeKey(runner);
  const restored = {}, duplicate = {};
  const show = (owner: object) => act(() => root.render(createElement(WaitingNotice, {
    owner, runner, now: () => performance.now(),
  })));
  const listen = () => {
    const stop = listenForDismissals(duplicate, true)!;
    dismissals.get(duplicate)!.check(key);
    act(() => vi.advanceTimersByTime(60));
    return stop;
  };
  const stopRestored = listenForDismissals(restored)!;
  let stopDuplicate;
  try {
    show({});
    const quota = () => { throw new DOMException("", "QuotaExceededError"); };
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(quota).mockImplementationOnce(quota);
    act(() => document.querySelector<HTMLButtonElement>("[data-relay-notice] button")!.click());
    act(() => root.render(null));
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.getItem("relay-notice:" + key)).toBe("1");
    if (order === "before") stopDuplicate = listen();
    show(restored);
    expect(document.querySelector("[data-relay-notice=bar]")).toBeTruthy();
    if (order === "after") stopDuplicate = listen();
    act(() => vi.advanceTimersByTime(5));
    act(() => root.render(null));
    sessionStorage.clear(); // The earlier duplicate never inherited the dismissal.
    show(duplicate);
    expect(document.querySelector("[data-relay-notice=bar]")).toBeTruthy();
  } finally {
    act(() => root.unmount());
    stopRestored();
    stopDuplicate?.();
    sessionStorage.clear();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(["once", "always"].flatMap(failure =>
  [0, 8000, -8000].map(jump => ({ failure, jump }))))(
  "shares before transfer when local storage fails $failure (clock shift $jump ms)", ({ failure, jump }) => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { channels, messages } = mockChannels();
  const root = createRoot(document.createElement("div"));
  const runner: RunnerNotice = { id: "match", leg: 2, teamSize: 3, name: "次の白", team: "white", startsAt: 63000 };
  const show = (owner: object, change: Partial<RunnerNotice> = {}) => {
    act(() => root.render(createElement(WaitingNotice, { owner, runner: { ...runner, ...change }, now: () => 54000 })));
    act(() => { vi.advanceTimersByTime(80); });
    return document.querySelector("[data-relay-notice]")?.getAttribute("data-relay-notice");
  };
  const source = {}, existing = {}, later = {};
  const stopSource = listenForDismissals(source)!;
  const stopExisting = listenForDismissals(existing)!;
  try {
    const quota = () => { throw new DOMException("", "QuotaExceededError"); };
    const write = vi.spyOn(Storage.prototype, "setItem");
    if (failure === "once") write.mockImplementationOnce(quota);
    else write.mockImplementation(quota);
    expect(show(source)).toBe("full");
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    act(() => root.render(null));
    vi.advanceTimersByTime(3000);
    vi.setSystemTime(Date.now() + jump);
    sessionStorage.clear(); // unrelated tabs do not inherit session storage
    expect(write.mock.contexts.filter(store => store === localStorage)).toHaveLength(2);
    expect(localStorage.length).toBe(failure === "once" ? 1 : 0);
    expect(show(existing)).toBe("bar");
    expect(messages).toEqual([{ key: noticeKey(runner), dismissed: true }]);
    const stopLater = listenForDismissals(later, true)!;
    act(() => root.render(null));
    vi.advanceTimersByTime(10);
    stopSource();
    stopExisting();
    channels.clear(); // both other documents closed before the transfer
    expect(dismissals.get(later)!.slots.get(noticeKey(runner))).toBeGreaterThan(performance.now());
    dismissals.get(later)!.check(noticeKey(runner));
    act(() => root.render(createElement(WaitingNotice, { owner: later, runner, now: () => 57000 })));
    expect(document.querySelector("[data-relay-notice=full]")).toBeNull();
    act(() => { vi.advanceTimersByTime(50); });
    expect(document.querySelector("[data-relay-notice=bar]")).toBeTruthy();
    expect(JSON.stringify(messages)).not.toContain(runner.name);
    expect(show(later, { team: "blue" })).toBe("full");
    expect(show(later, { leg: 3 })).toBe("full");
    expect(show(later, { id: "another" })).toBe("full");
    act(() => root.render(null));
    vi.advanceTimersByTime(10000);
    stopLater();
    expect(channels.size).toBe(0);
  } finally {
    act(() => root.unmount());
    sessionStorage.clear();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("inherits the anchor bar after a local quota error and closure of the opener", () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const runner: RunnerNotice = { id: "final", leg: 3, teamSize: 3, name: "最後の白", team: "white", startsAt: 126000 };
  const show = (slot = runner) => {
    act(() => root.render(createElement(WaitingNotice, { owner: {}, runner: slot, now: () => slot.startsAt - 7000 })));
    return document.querySelector("[data-relay-notice]")?.getAttribute("data-relay-notice");
  };
  try {
    expect(show()).toBe("full");
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new DOMException("", "QuotaExceededError"); });
    act(() => document.querySelector<HTMLButtonElement>("[data-relay-notice] button")!.click());
    expect(localStorage.length).toBe(1);
    localStorage.clear();
    const inherited = JSON.parse(JSON.stringify(sessionStorage));
    expect(Object.keys(inherited)).toEqual(["relay-notice:" + noticeKey(runner)]);
    expect(JSON.stringify(inherited)).not.toContain(runner.name);
    act(() => root.render(null));
    vi.clearAllTimers(); // closing the opener also drops its cleanup timer
    sessionStorage.clear();
    for (const key of Object.keys(inherited)) sessionStorage.setItem(key, inherited[key]);
    expect(show()).toBe("bar");
    expect(show({ ...runner, leg: 2 })).toBe("full");
    act(() => { vi.advanceTimersByTime(10001); });
    expect(show()).toBe("full");
  } finally {
    act(() => root.unmount());
    vi.restoreAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("enters the preview on a clock correction across ten seconds", () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const runner: RunnerNotice = { id: "early", leg: 2, teamSize: 2, name: "青", team: "blue", startsAt: 63000 };
  const root = createRoot(document.createElement("div"));
  let now = 52700;
  try {
    act(() => root.render(createElement(WaitingNotice, { owner: {}, runner, now: () => now })));
    expect(document.querySelector("[data-relay-notice]")).toBeNull();
    now += 400;
    act(() => vi.advanceTimersToNextFrame());
    expect(document.querySelector("[data-relay-seconds]")?.textContent).toBe("10");
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("hides the waiting runner's notice in a hidden tab and checks the boundary on return", () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const runner: RunnerNotice = { id:"hidden", team:"blue", leg:2, teamSize:2, name:"選手", startsAt:3200 };
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const visibility = (value: boolean) => act(() => {
    hidden.mockReturnValue(value);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const notice = () => document.querySelector("[data-relay-notice]");
  try {
    act(() => root.render(createElement(WaitingNotice, { owner:{}, runner, now:() => performance.now() })));
    expect(notice()).toBeTruthy();
    visibility(true);
    expect(notice()).toBeNull();
    visibility(false);
    expect(notice()).toBeTruthy();
    visibility(true);
    act(() => vi.advanceTimersByTime(200));
    visibility(false);
    expect(notice()).toBeNull();
  } finally {
    act(() => root.unmount());
    hidden.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
