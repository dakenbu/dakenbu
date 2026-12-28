// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LiveLobby, LiveView } from "../../shared/room-live";
import type { RevealPhrase } from "../../shared/temporary-entry";
import { HostPhrase } from "./host-phrase";

const start = 1_800_000_000_000;
const lobby: LiveLobby = {
  id: "one", title: "日常", packId: "daily", number: 1, kind: "lobby", count: 2, expiresAt: start + 3600000,
  readyCount: 2, seat: null, ready: false, canStart: true,
};
const phrase = "漢字  さくら🌸Ａ";
let host: HostPhrase;
let word: HTMLElement;
let unmount: () => void;
let requests: RevealPhrase[];
let checks: string[];
let hidden: boolean;
let send: boolean;
function state(round: LiveView["round"] = lobby, changes: Partial<LiveView> = {}, now = start) {
  return {
    view: { version: 1, owner: true, round, temporary: { code: "k7m", expiresAt: start + 3720000, hasHistory: false }, ...changes },
    now, supportsPhraseReveal: true as const,
  };
}
function auth(snapshot: Parameters<HostPhrase["observe"]>[0] = state()) {
  host.auth();
  host.observe(snapshot, true, "new");
}
function answer(request = requests.at(-1)!, remainingMs = 10_000, value = phrase) {
  host.reply({ ...request, type: "phraseRevealed", remainingMs, phrase: value });
}
function check(id = checks.at(-1)!, snapshot: Parameters<HostPhrase["observe"]>[0] = state(), order: "new" | "stale" | "equal" = "new") {
  return host.observe({ ...snapshot, check: id }, true, order);
}
function hide(next: boolean) {
  hidden = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers({ now: start });
  hidden = false;
  send = true;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  checks = [];
  requests = [];
  host = new HostPhrase(msg => {
    if (msg.type === "revealPhrase") requests.push(msg);
    else checks.push(msg.check!);
    return send;
  });
  word = document.createElement("bdi");
  host.attach(word);
  unmount = host.mount();
});
afterEach(() => {
  unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("does not enable the control on a truthy but malformed capability", () => {
  auth({ ...state(), supportsPhraseReveal: "true" as unknown as true });
  host.act();
  expect(requests).toHaveLength(0);
  expect(host.snapshot()).toBe("legacy");
});

it("discloses nothing on connection, preserves the display across count changes and never prolongs it", () => {
  auth();
  expect(host.snapshot()).toBe("idle");
  expect(requests).toHaveLength(0);
  host.act();
  expect(host.snapshot()).toBe("waiting");
  expect(requests).toHaveLength(1);
  expect(requests[0].requestId).toMatch(/^[a-f0-9]{32}$/);
  host.observe(state({ ...lobby, count: 20 }), false, "new");
  answer(undefined, 11000);
  expect(word.textContent === phrase).toBe(true);
  expect(host.snapshot()).toBe("shown");
  vi.advanceTimersByTime(9999);
  host.observe(state({ ...lobby, count: 19 }), true, "new");
  expect(word.textContent === phrase).toBe(true);
  vi.advanceTimersByTime(1);
  expect(host.snapshot()).toBe("idle");
  expect(word.textContent === "").toBe(true);
});

it("bounds the wait and the display from send time, even with a delayed reply", () => {
  auth();
  host.act();
  vi.advanceTimersByTime(2999);
  answer(undefined, 3000);
  expect(host.snapshot()).toBe("shown");
  vi.advanceTimersByTime(1);
  expect(host.snapshot()).toBe("cooldown");
  host.act();
  expect(requests.length).toBe(1);
  vi.advanceTimersByTime(999);
  host.act();
  vi.advanceTimersByTime(3000);
  answer();
  expect(host.snapshot()).toBe("retry");
  expect(word.textContent === "").toBe(true);
  expect(requests.length).toBe(2);
  host.act();
  expect(host.snapshot()).toBe("waiting");
  host.reply({ ...requests.at(-1)!, type: "phraseUnavailable" });
  expect(host.snapshot()).toBe("retry");
  answer();
  expect(word.textContent === "").toBe(true);
});

it.each([0, -10, NaN, Infinity, 1.25, 100])("ends the request immediately for invalid or exhausted time (%s)", remaining => {
  auth();
  host.act();
  vi.advanceTimersByTime(100);
  answer(undefined, remaining);
  expect(host.snapshot()).toBe("retry");
  expect(word.textContent === "").toBe(true);
});

it("rejects noncanonical, invalid and unmatched replies without overriding the current request", () => {
  auth();
  host.act();
  const first = requests[0];
  host.act();
  host.act();
  expect(requests[1].requestId).not.toBe(first.requestId);
  answer(first);
  answer({ ...requests[1], id: "elsewhere" });
  host.reply({ ...first, type: "phraseUnavailable" });
  expect(host.snapshot()).toBe("waiting");
  answer(undefined, 4000, " test ");
  expect(host.snapshot()).toBe("retry");
  for (const bad of ["xx", "あ".repeat(33), "か\u3099っこう", "foo\nbar"]) {
    host.act();
    answer(undefined, 4000, bad);
    expect(host.snapshot()).toBe("retry");
    expect(word.textContent === "").toBe(true);
  }
  host.act();
  answer();
  answer(first, 1000, "another word");
  host.reply({ ...requests.at(-1)!, type: "phraseUnavailable" });
  expect(word.textContent === phrase).toBe(true);
  host.act();
  vi.advanceTimersByTime(999);
  expect(host.snapshot()).toBe("cooldown");
  vi.advanceTimersByTime(1);
  expect(host.snapshot()).toBe("idle");
  send = false;
  host.act();
  expect(host.snapshot()).toBe("retry");
});

it.each(["blur", "hidden", "offline", "freeze", "escape", "disconnect", "action", "unmount", "role", "closed", "new", "game", "print"])(
  "immediately forgets the text and invalidates in-flight replies on %s", action => {
    const cancel = (current: LiveLobby) => {
      if (action === "blur" || action === "offline" || action === "print") {
        window.dispatchEvent(new Event(action === "print" ? "beforeprint" : action));
      } else if (action === "freeze") document.dispatchEvent(new Event("freeze"));
      else if (action === "escape") window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true }));
      else if (action === "disconnect") host.disconnect();
      else if (action === "hidden") hide(true);
      else if (action === "action") host.setBlocked(true);
      else if (action === "unmount") host.attach(null);
      else if (action === "role") host.observe(state(current, { owner: false }), true, "new");
      else if (action === "closed") host.observe(state(current, { temporary: { ...state().view.temporary, closed: true } }), false, "new");
      else if (action === "new") host.observe(state({ ...current, id: "new" }), true, "new");
      else host.observe(state({ ...current, kind: "game", startsAt: start, endsAt: start + 60000, participant: false, canPlay: false }), true, "new");
    };
    auth();
    host.act();
    answer();
    expect(host.snapshot()).toBe("shown");
    cancel(lobby);
    expect(word.textContent === "").toBe(true);
    expect(host.snapshot()).not.toBe("shown");
    vi.advanceTimersByTime(1000);
    host.disconnect();
    host.setBlocked(false);
    host.attach(word);
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));
    hide(false);
    const second = { ...lobby, id: "two" };
    auth(state(second));
    host.act();
    expect(host.snapshot()).toBe("waiting");
    const pending = requests.at(-1)!;
    expect(pending.id).toBe(second.id);
    cancel(second);
    expect(host.snapshot()).not.toBe("waiting");
    if (["role", "closed", "new", "game"].includes(action)) expect(host.snapshot()).toBe("none");
    answer(pending);
    expect(word.textContent === "").toBe(true);
    expect(host.snapshot()).not.toBe("shown");
    expect(requests).toHaveLength(2);
  });

it.each(["waiting", "shown"])("lets the IME handle Process/Escape and also clears %s", stage => {
  auth();
  host.act();
  if (stage === "shown") answer();
  const event = new KeyboardEvent("keydown", { key: "Process", code: "Escape", isComposing: true, cancelable: true });
  expect(window.dispatchEvent(event)).toBe(true);
  answer();
  expect(word.textContent === "").toBe(true);
  expect(host.snapshot()).toBe(stage === "shown" ? "cooldown" : "idle");
});

it.each([false, true])("requires a fresh check for a changed number or deadline even at equal version and time (socket %s)", socket => {
  for (const changed of [
    state({ ...lobby, expiresAt: lobby.expiresAt - 1 }),
    state(lobby, { temporary: { ...state().view.temporary, code: "s7n" } }),
  ]) {
    host.disconnect();
    auth();
    host.act();
    answer();
    expect(host.snapshot()).toBe("shown");
    host.observe(changed, socket, "equal");
    expect(word.textContent === "").toBe(true);
    expect(host.snapshot()).toBe("none");
    const first = checks.at(-1);
    expect(first).toBeTruthy();
    host.observe(changed, true, "new");
    expect(host.snapshot()).toBe("none");
    expect(check(first, changed)).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(host.snapshot()).toBe("idle");
  }
});

it.each([true, false])("recovers from HTTP overtaking the initial state (new scheme %s)", newer => {
  const snapshot = { ...state(), supportsPhraseReveal: newer ? true as const : undefined };
  host.auth();
  host.observe(snapshot, false, "new");
  expect(host.snapshot()).toBe("none");
  host.observe(snapshot, true, "stale");
  expect(checks.length).toBe(1);
  expect(host.observe({ ...snapshot, check: checks[0] }, true, "stale")).toBe(false);
  expect(host.snapshot()).toBe("none");
  host.heartbeat();
  expect(checks[1]).not.toBe(checks[0]);
  host.observe({ ...snapshot, check: checks[1] }, true, "equal");
  expect(host.snapshot()).toBe(newer ? "idle" : "legacy");
  expect(requests.length).toBe(0);
});

it.each([true, false])("retains the accepted lobby but never the socket proof on reconnect (new scheme %s)", newer => {
  const latest = { ...state(lobby, { version: 2 }), supportsPhraseReveal: newer ? true as const : undefined };
  const expected = newer ? "idle" : "legacy";
  auth(latest);
  expect(host.snapshot()).toBe(expected);
  host.disconnect();
  expect(host.snapshot()).toBe("none");
  expect(host.heartbeat()).toBe(false);
  host.auth();
  host.observe(state(), true, "stale");
  expect(checks).toHaveLength(1);
  host.observe(latest, true, "equal");
  expect(host.snapshot()).toBe("none");
  expect(check(checks[0], latest, "equal")).toBe(true);
  expect(host.snapshot()).toBe(expected);
  host.disconnect();
  host.auth();
  host.observe(latest, true, "equal");
  expect(host.snapshot()).toBe(expected);
  expect(checks).toHaveLength(1);
  host.disconnect(true);
  host.auth();
  host.observe(state(), true, "stale");
  expect(checks).toHaveLength(1);
  expect(host.snapshot()).toBe("none");
  expect(requests).toHaveLength(0);
});

it.each([false, true])("does not mark an unordered game as an accepted start (socket %s)", socket => {
  auth();
  host.act();
  answer();
  const unknown = state({ ...lobby, kind: "game", startsAt: start, endsAt: start + 60_000,
    participant: false, canPlay: false }, { version: NaN });
  host.observe(unknown, socket, "unknown");
  expect(word.textContent === "").toBe(true);
  expect(host.snapshot()).toBe("none");
  expect(checks).toHaveLength(1);
  expect(check()).toBe(true);
  vi.advanceTimersByTime(1000);
  expect(host.snapshot()).toBe("idle");
  expect(requests).toHaveLength(1);
});

it("requires a new check when the pack changes while waiting for confirmation", () => {
  auth();
  hide(true);
  hide(false);
  const previous = checks[0];
  const next = state({ ...lobby, id: "next-pack", packId: "other" }, { version: 2 });
  host.observe(next, false, "new");
  expect(checks).toHaveLength(2);
  expect(check(previous, next)).toBe(false);
  expect(host.snapshot()).toBe("none");
  expect(check(checks[1], next)).toBe(true);
  expect(host.snapshot()).toBe("idle");
  expect(requests).toHaveLength(0);
});

it("does not use the independent standings check when a return check is still in flight", () => {
  auth();
  hide(true);
  hide(false);
  expect(checks).toHaveLength(1);
  vi.advanceTimersByTime(2500);
  const other = checks[0] === "f".repeat(32) ? "a".repeat(32) : "f".repeat(32);
  expect(check(other)).toBe(false);
  expect(host.snapshot()).toBe("none");
  expect(host.heartbeat()).toBe(false);
  expect(check(checks[0])).toBe(true);
  expect(host.snapshot()).toBe("idle");
  expect(requests).toHaveLength(0);
});

it("waits for the next heartbeat after HTTP overtakes the check sent on return", () => {
  auth();
  hide(true);
  hide(false);
  const newer = state({ ...lobby, count: 3 }, { version: 2 });
  host.observe(newer, false, "new");
  expect(check(checks[0], state(), "stale")).toBe(false);
  expect(checks).toHaveLength(1);
  expect(check(checks[0], newer, "equal")).toBe(false);
  expect(host.snapshot()).toBe("none");
  expect(host.heartbeat()).toBe(true);
  expect(checks[1]).not.toBe(checks[0]);
  expect(check(checks[1], newer, "equal")).toBe(true);
  expect(host.snapshot()).toBe("idle");
  expect(requests).toHaveLength(0);
});

it("refuses pre-return authentication, stale checks, mismatched responses and timeouts", () => {
  host.auth();
  hide(true);
  hide(false);
  host.observe(state(), true, "new");
  expect(host.snapshot()).toBe("none");
  const first = checks[0];
  hide(true);
  hide(false);
  expect(checks).toHaveLength(2);
  expect(first).not.toBe(checks[1]);
  expect(check(first)).toBe(false);
  host.observe(state(), true, "new");
  host.observe(state(), false, "new");
  expect(host.snapshot()).toBe("none");
  expect(host.heartbeat()).toBe(false);
  vi.advanceTimersByTime(3000);
  expect(check()).toBe(false);
  expect(host.heartbeat()).toBe(true);
  expect(checks).toHaveLength(3);
  expect(check(checks[1])).toBe(false);
  expect(check()).toBe(true);
  expect(host.snapshot()).toBe("idle");
  expect(requests).toHaveLength(0);
});

it.each([true, false])("hides the button or legacy notice at the exact cutoff without a push (%s)", newer => {
  vi.setSystemTime(start - 7 * 86400000);
  auth({ ...state({ ...lobby, expiresAt: start + 2000 }), supportsPhraseReveal: newer ? true : undefined });
  if (newer) {
    host.act();
    answer();
  }
  vi.advanceTimersByTime(1999);
  expect(host.snapshot()).toBe(newer ? "shown" : "legacy");
  vi.advanceTimersByTime(1);
  expect(host.snapshot()).toBe("none");
  expect(word.textContent === "").toBe(true);
  if (newer) host.reply({ ...requests[0], type: "phraseUnavailable" });
  expect(host.snapshot()).toBe("none");
});

it.each([true, false])("does not reopen the cutoff on a late count change (%s)", newer => {
  const snapshot = (now: number, count: number) => ({
    ...state({ ...lobby, expiresAt: start + 5000, count }, {}, now),
    supportsPhraseReveal: newer ? true as const : undefined,
  });
  host.auth();
  vi.advanceTimersByTime(2000);
  host.observe(snapshot(start + 2000, 2), true, "new");
  expect(host.snapshot()).toBe(newer ? "idle" : "legacy");
  vi.advanceTimersByTime(1000);
  expect(host.snapshot()).toBe("none");
  vi.advanceTimersByTime(1000);
  host.observe(snapshot(start + 4000, 3), true, "new");
  host.observe(snapshot(start + 4001, 4), false, "new");
  expect(host.heartbeat()).toBe(false);
  expect(checks).toHaveLength(0);
  expect(host.snapshot()).toBe("none");
  host.disconnect();
  auth(snapshot(start + 4002, 4));
  expect(host.snapshot()).toBe(newer ? "idle" : "legacy");
});

it("subtracts time in flight, rechecks clock jumps, and never repaints a discarded reply", () => {
  host.auth();
  vi.advanceTimersByTime(1500);
  host.observe(state({ ...lobby, expiresAt: start + 2000 }), true, "new");
  vi.advanceTimersByTime(499);
  expect(host.snapshot()).toBe("idle");
  vi.advanceTimersByTime(1);
  expect(host.snapshot()).toBe("none");
  host.disconnect();
  auth();
  host.act();
  answer();
  vi.setSystemTime(Date.now() + 40 * 60_000);
  host.tick();
  expect(host.snapshot()).toBe("none");
  expect(checks.length).toBe(1);
  expect(check()).toBe(true);
  answer();
  expect(word.textContent === "").toBe(true);
  vi.advanceTimersByTime(1000);
  expect(host.snapshot()).toBe("idle");
  vi.setSystemTime(Date.now() - 10000);
  host.tick();
  expect(host.snapshot()).toBe("none");
  expect(checks.length).toBe(2);
});

it("revalidates even a brief wall-clock reversal that stays after the original send", () => {
  auth();
  host.act();
  answer();
  vi.advanceTimersByTime(1000);
  host.tick();
  vi.setSystemTime(Date.now() - 100);
  host.tick();
  expect(word.textContent === "").toBe(true);
  expect(checks.length).toBe(1);
});

it("never revives a started id and only arms a replacement after its own check", () => {
  auth();
  const game = { ...lobby, kind: "game" as const, startsAt: start, endsAt: start + 60000, participant: false, canPlay: false };
  host.observe(state(game), true, "new");
  host.observe(state(), false, "stale");
  host.observe(state(), true, "equal");
  expect(checks).toHaveLength(0);
  expect(host.snapshot()).toBe("none");
  const next = state({ ...lobby, id: "new" });
  host.observe(next, false, "new");
  expect(host.snapshot()).toBe("none");
  host.observe(next, true, "new");
  expect(host.snapshot()).toBe("none");
  expect(check(checks[0], next)).toBe(true);
  expect(host.snapshot()).toBe("idle");
  host.act();
  expect(requests[0].id).toBe("new");
});
