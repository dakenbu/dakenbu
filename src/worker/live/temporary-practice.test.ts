import { describe, expect, it } from "vitest";
import { TEMP_LIFETIME, TEMP_PACKS } from "../../shared/room-live";
import { action, submit } from "./round";
import { TemporaryPractice } from "./temporary-practice";

const base = Date.UTC(2026, 11, 21, 2);
const end = base + TEMP_LIFETIME;
const [daily, academic] = TEMP_PACKS;
const setup = (expiresAt = end) => {
  const room = new TemporaryPractice(daily.id, base, expiresAt);
  const host = room.viewer("guest-host", "host-tab", true);
  const one = room.viewer("guest-1", "tab-1", false);
  const two = room.viewer("guest-2", "tab-2", false);
  const late = room.viewer("guest-3", "tab-3", false);
  const round = (now: number, second = two, keys = 1) => {
    const id = room.state.round!.id;
    for (const [user, name] of [[one, "太郎"], [second, "花子"]] as const) {
      expect(room.join(user, id, name, now)).toBeUndefined();
      expect(action(room.state, id, user, "ready", now)).toBeUndefined();
    }
    expect(room.start(id, now)).toBeUndefined();
    for (const user of [one, second]) {
      const log = { wordId: room.pack.words[0].id, completed: false, completedAtMs: 60000,
        correctKeys: user === one ? keys : 1, missKeys: 0 };
      expect(submit(room.state, id, user, room.pack, [log], now + 64000)).toEqual({ receipt: "accepted" });
    }
    expect(room.advance(now + 65999)).toBe(true);
    expect(room.read(host).results.some(r => r.id === id)).toBe(false);
    expect(room.advance(now + 66000)).toBe(true);
    return id;
  };
  return { room, host, one, two, late, round };
};

describe("temporary practice", () => {
  it("uses the registered name and history in a tab duplicated before the first join", () => {
    const { room, host, one, late, round } = setup();
    const copy = room.viewer(one.member!.id, "copy", false);
    expect(room.view(copy).nickname).toBeUndefined();
    const first = round(base);
    expect(room.view(copy)).toMatchObject({ nickname: "太郎", result: { id: first, participant: true }, temporary: { best: 10 } });
    expect(room.read(copy)).toEqual(room.read(one));
    expect(room.view(late).nickname).toBeUndefined();
    const next = room.state.round!.id;
    expect(room.join(copy, next, "花子", base + 67000)).toMatch(/名前/);
    expect(room.view(host).round?.count).toBe(0);
    expect(room.join(copy, next, undefined, base + 67001)).toBeUndefined();
    expect(room.view(host).round).toMatchObject({ count: 1, roster: [{ name: "太郎" }] });
    expect(room.view(one).round).toMatchObject({ seat: "elsewhere" });
  });

  it("shares only the rounds each guest played, including after a same-tab reload and pack change", () => {
    const { room, host, one, two, late, round } = setup();
    const first = round(base);
    expect(room.read(late).results).toEqual([]);
    expect(room.view(late).result).toBeUndefined();
    expect(room.changePack(room.state.round!.id, academic.id)).toBeUndefined();
    const second = round(base + 67000, late, 2);
    const reload = room.viewer("guest-1", "fresh-tab", false);
    expect(room.view(reload).nickname).toBe("太郎");
    expect(room.read(reload)).toEqual(room.read(one));
    expect(room.read(host).results.map(r => r.id)).toEqual([second, first]);
    expect(room.read(one).results.map(r => r.number)).toEqual([2, 1]);
    expect(room.read(two).results.map(r => r.id)).toEqual([first]);
    expect(room.read(late).results.map(r => r.id)).toEqual([second]);
    expect(room.view(one).temporary?.best).toBe(20);
    expect(room.view(two).temporary?.best).toBe(10);
    expect(room.view(host).temporary?.best).toBeUndefined();
    expect(JSON.stringify(room.read(host))).not.toMatch(/memberId|guest-|tab-|seatVersion/);
    expect(room.read(room.viewer("new-guest", "tab-1", false)).results).toEqual([]);
  });

  it("does not reset the invitation, owner or lobby deadlines when the host changes the pack", () => {
    const { room, host, one } = setup();
    const old = room.state.round!.id;
    const timeout = room.deadline;
    room.changePack(old, academic.id);
    expect(room.deadline).toBe(timeout);
    expect(room.join(one, old, "太郎", base + 30000)).toMatch(/受付状況/);
    expect(room.view(host).round?.count).toBe(0);
    expect(room.advance(base + 120000)).toBe(false);
  });

  it("keeps the greeting fixed to recruitment even across a time-of-day boundary", () => {
    const room = new TemporaryPractice(daily.id, base - 60000, end); // 10:59 JST
    room.ping(room.viewer("guest-host", "tab", true), base);
    expect(room.advance(base + 30000)).toBe(true);
    expect(room.changePack(room.state.round!.id, academic.id)).toBeUndefined();
    expect(room.pack.words[0].display).toBe("おはようございます");
  });

  it("keeps the first standings and best beyond ten minutes while the same URL is active", () => {
    const { room, host, one, two, late, round } = setup();
    const first = round(base, two, 2);
    for (let n = 1; n <= 11; n++) {
      const now = base + 67000 * n;
      expect(room.advance(now)).toBe(true);
      room.ping(host, now);
      round(now, late);
    }
    expect(room.state.result?.id).not.toBe(first);
    expect(room.read(host).results).toHaveLength(12);
    expect(room.read(one).results.at(-1)?.id).toBe(first);
    expect(room.read(two).results.map(r => r.id)).toEqual([first]);
    expect(room.read(late).results.some(r => r.id === first)).toBe(false);
    expect(room.view(one).temporary?.best).toBe(20);
  });

  it("does not count a waiting player's or spectator's heartbeat as the host's presence", () => {
    const { room, one, late, host } = setup();
    room.ping(host, base);
    expect(room.join(one, room.state.round!.id, "太郎", base)).toBeUndefined();
    expect(action(room.state, room.state.round!.id, one, "ready", base)).toBeUndefined();
    for (let t = 5000; t < 120000; t += 5000) {
      expect(room.advance(base + t)).toBe(true);
      room.ping(one, base + t);
      room.ping(late, base + t);
    }
    expect(room.advance(base + 119999)).toBe(true);
    expect(room.view(host).round?.count).toBe(1);
    expect(room.advance(base + 120000)).toBe(false);
  });

  it.each([false, true])("lets a present host wait until minute 60 before starting (rematch %s)", rematch => {
    const { room, host, round, one, late } = setup();
    const first = rematch ? round(base) : undefined;
    const opened = rematch ? base + 66000 : base;
    const id = room.state.round!.id;
    for (let now = opened + 60000; now < room.lastStart; now += 60000) {
      expect(room.advance(now)).toBe(true);
      room.ping(host, now);
      expect(room.state.round).toMatchObject({ id, kind: "lobby", expiresAt: end });
      if (rematch && now === opened + 600000) {
        expect(room.view(one).result).toBeUndefined();
        expect(room.read(one).results.map(r => r.id)).toEqual([first]);
        expect(room.read(late).results).toEqual([]);
      }
    }
    expect(room.lastStart).toBe(base + 60 * 60000);
    expect(room.advance(base + 60 * 60000)).toBe(true);
    room.ping(host, room.lastStart);
    expect(room.changePack(id, academic.id)).toBeUndefined();
    expect(room.view(one).temporary).toMatchObject({ expiresAt: end, closesAt: room.lastStart });
    expect(room.view(one).round).toMatchObject({ expiresAt: room.lastStart });
    const last = round(base + 60 * 60000);
    expect(room.view(one).temporary).toMatchObject({ expiresAt: end, closesAt: base + 62 * 60000 });
    expect(room.view(one).round).toBeNull();
    expect(room.advance(end - 1)).toBe(true);
    expect(room.read(host).results.map(r => r.id)).toEqual(rematch ? [last, first] : [last]);
    expect(room.advance(end)).toBe(false);
  });

  it("closes an unused invitation one millisecond after the last possible start", () => {
    const { room, host } = setup();
    for (let minute = 1; minute <= 60; minute++) {
      const now = base + minute * 60000;
      expect(room.advance(now)).toBe(true);
      room.ping(host, now);
    }
    expect(room.deadline).toBe(base + 60 * 60000 + 1);
    expect(room.start(room.state.round!.id, room.lastStart)).toMatch(/準備/);
    expect(room.advance(room.deadline)).toBe(false);
    expect(room.start(room.state.round!.id, room.lastStart + 1)).toMatch(/受付/);
  });

  it.each([
    [58 * 60000, 60 * 60000], [58 * 60000 + 1, 60 * 60000 + 1],
    [59 * 60000, 61 * 60000], [60 * 60000 - 1, 62 * 60000 - 1],
  ])("keeps at least two minutes for a start at %i ms but never moves the cutoff", (offset, until) => {
    const { room, host, round, one } = setup();
    for (let t = 60000; t <= offset; t += 60000) {
      expect(room.advance(base + t)).toBe(true);
      room.ping(host, base + t);
    }
    const id = round(base + offset);
    expect(room.lastStart).toBe(base + 3600000);
    expect(room.view(one).temporary?.closesAt).toBe(base + until);
    expect(room.start(id, room.lastStart + 1)).toMatch(/受付/);
    expect(room.advance(base + until - 1)).toBe(true);
    expect(room.read(one).results[0]?.id).toBe(id);
    expect(room.advance(base + Math.max(until, 3600001))).toBe(false);
  });

  it("allows another late start but never adds two minutes to a previous extension", () => {
    const { room, host, round } = setup();
    for (let t = 60000; t <= 3480000; t += 60000) {
      expect(room.advance(base + t)).toBe(true);
      room.ping(host, base + t);
    }
    const first = round(base + 3490000);
    expect(room.view(host).temporary?.closesAt).toBe(base + 3610000);
    expect(room.view(host).round).toMatchObject({ expiresAt: base + 3600000 });
    expect(room.advance(base + 3600000)).toBe(true);
    const second = round(base + 3600000);
    expect(room.view(host).temporary?.closesAt).toBe(base + 3720000);
    expect(room.read(host).results.map(result => result.id)).toEqual([second, first]);
    expect(room.advance(base + 3720000)).toBe(false);
  });

  it("keeps ready seats past ten minutes, but never lets players replace a missing host", () => {
    const { room, host, one, two } = setup();
    const id = room.state.round!.id;
    for (const user of [one, two]) {
      expect(room.join(user, id, user.tab, base)).toBeUndefined();
      expect(action(room.state, id, user, "ready", base)).toBeUndefined();
    }
    for (let t = 5000; t < 780000; t += 5000) {
      const now = base + t;
      expect(room.advance(now)).toBe(true);
      if (t <= 660000) room.ping(host, now);
      for (const user of [one, two]) room.ping(user, now);
      expect(room.view(host).round).toMatchObject({ id, readyCount: 2, canStart: true });
    }
    expect(room.advance(base + 780000)).toBe(false);
  });

  it("keeps an already-started round through reveal before waiting two minutes for an absent host", () => {
    const { room, round } = setup();
    round(base);
    expect(room.advance(base + 66000 + 119999)).toBe(true);
    expect(room.advance(base + 66000 + 120000)).toBe(false);
  });

  it("clears the waiting list at the last-start cutoff and keeps the book only until expiry", () => {
    const { room, one, host, round } = setup(base + 180000);
    round(base);
    expect(room.state.round).toBeUndefined();
    expect(room.view(one).round).toBeNull();
    expect(room.read(one).results).toHaveLength(1);
    for (const t of [75000, 90000, 115000]) {
      room.disconnect(host, base + t - 5000);
      expect(room.advance(base + t)).toBe(true);
      room.ping(host, base + t);
      expect(room.read(one).results).toHaveLength(1);
    }
    expect(room.advance(base + 119999)).toBe(true);
    expect(room.advance(base + 120000)).toBe(false);
  });

  it("prevents a ready seat from waiting after the last possible start", () => {
    const { room, one, host, round } = setup(base + 190000);
    round(base);
    const id = room.state.round!.id;
    room.join(one, id, undefined, base + 67000);
    expect(room.advance(base + 70000)).toBe(true);
    expect(room.state.round?.kind).toBe("lobby");
    expect(room.advance(base + 70001)).toBe(true);
    expect(room.state.round).toBeUndefined();
    expect(room.start(id, base + 70001)).toMatch(/受付/);
    expect(room.read(host).results).toHaveLength(1);
  });

  it("closes two minutes after the last start even if the absent host would have longer to return", () => {
    const { room, round, one } = setup(base + 200000);
    round(base);
    expect(room.advance(base + 80001)).toBe(true);
    expect(room.view(one).round).toBeNull();
    expect(room.deadline).toBe(base + 120000);
    expect(room.advance(base + 119999)).toBe(true);
    expect(room.read(one).results).toHaveLength(1);
    expect(room.advance(base + 120000)).toBe(false);
  });

  it("accepts a final start at exactly two minutes remaining, with an absolute cap on reading", () => {
    const { room, host, round } = setup(base + 200000);
    room.ping(host, base + 80000);
    round(base + 80000);
    expect(room.view(host).result?.total).toBe(2);
    expect(room.view(host).round).toBeNull();
    expect(room.advance(base + 200000)).toBe(false);
  });

  it("expires the live reveal after ten minutes without deleting history or shortening the invite", () => {
    const { room, one, host, round } = setup(base + 840000);
    round(base);
    for (let t = 120000; t <= 600000; t += 60000) {
      expect(room.advance(base + t)).toBe(true);
      room.ping(host, base + t);
    }
    expect(room.advance(base + 600001)).toBe(true);
    expect(room.view(one).round?.kind).toBe("lobby");
    room.ping(host, base + 660000);
    expect(room.view(one).temporary).toMatchObject({ closesAt: base + 720000, expiresAt: base + 840000 });
    expect(room.advance(base + 665999)).toBe(true);
    expect(room.view(one).result).toBeDefined();
    expect(room.advance(base + 666000)).toBe(true);
    expect(room.view(one).result).toBeUndefined();
    expect(room.advance(base + 719999)).toBe(true);
    expect(room.read(one).results).toHaveLength(1);
    expect(room.advance(base + 720000)).toBe(true);
    expect(room.advance(base + 720001)).toBe(false);
  });

  it("permits only host-side seat references, rejects a stale removal and frees a disconnected seat", () => {
    const { room, host, one } = setup();
    const id = room.state.round!.id;
    room.join(one, id, "太郎", base);
    const hostLobby = room.view(host).round;
    const guestLobby = room.view(one).round;
    if (hostLobby?.kind !== "lobby" || guestLobby?.kind !== "lobby") throw new Error("expected lobby");
    expect(guestLobby.roster?.[0].seatVersion).toBeUndefined();
    expect(room.changePack(id, academic.id)).toMatch(/待機/);
    const old = hostLobby.roster![0].seatVersion!;
    expect(room.remove(id, old)).toBeUndefined();
    expect(room.join(one, id, undefined, base + 10)).toBeUndefined();
    expect(room.remove(id, old)).toMatch(/待機/);
    room.disconnect(one, base + 100);
    room.advance(base + 10099);
    expect(room.view(one).round?.count).toBe(1);
    room.advance(base + 10100);
    expect(room.view(one).round?.count).toBe(0);
  });
});
