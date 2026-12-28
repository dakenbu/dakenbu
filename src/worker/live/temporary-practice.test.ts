import { describe, expect, it } from "vitest";
import { TEMP_LIFETIME, TEMP_PACKS } from "../../shared/room-live";
import { LiveMeter } from "./metrics";
import { action, submit } from "./round";
import { TemporaryPractice } from "./temporary-practice";

const base = Date.UTC(2026, 11, 21, 2);
const end = base + TEMP_LIFETIME;
const [daily, academic] = TEMP_PACKS;
const setup = (expiresAt = end, meter?: LiveMeter) => {
  const room = new TemporaryPractice(daily.id, base, expiresAt, meter);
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

function nearCutoff() {
  // Typing ends three seconds before the last start. Until the last
  // receipt arrives, collection can still push the reveal past it.
  const state = setup(base + 67000 + 120000);
  const { room, one, two } = state;
  const id = room.state.round!.id;
  for (const player of [one, two]) {
    room.connect(player, base);
    room.join(player, id, player.tab, base);
    room.act(player, id, "ready", base);
  }
  expect(room.start(id, base)).toBeUndefined();
  const logs = [{ wordId: room.pack.words[0].id, completed: false, completedAtMs: 60000, correctKeys: 1, missKeys: 0 }];
  return { ...state, id, logs, endsAt: base + 64000 };
}

describe("temporary practice", () => {
  it.each(TEMP_PACKS)("takes three distinct $title examples from the pool after the opening greeting", ({ id, title, examples }) => {
    const { pack } = new TemporaryPractice(id, base, end);
    expect(pack.title).toBe(title);
    expect(examples).toHaveLength(3);
    expect(new Set(examples).size).toBe(3);
    const prompts = pack.words.slice(1).map(word => word.display);
    for (const example of examples) expect(prompts).toContain(example);
  });

  it.each([-1, 0, 1])("recruits only when collection fixes a reveal before the cutoff (offset %i ms)", offset => {
    const { room, one, two, id, logs, endsAt, late } = nearCutoff();
    room.advance(endsAt);
    expect(submit(room.state, id, one, room.pack, logs, endsAt)).toEqual({ receipt: "accepted" });
    const threshold = room.lastStart - 1000;
    expect(room.deadline).toBe(threshold);
    room.advance(threshold - 1);
    expect(room.closedForEntry).toBe(false);
    const version = room.state.version;
    room.advance(threshold + offset);
    if (offset >= 0) expect(room.state.version).toBeGreaterThan(version);
    expect(room.view(late).temporary?.closed).toBe(offset >= 0);
    expect(submit(room.state, id, two, room.pack, logs, threshold + offset)).toEqual({ receipt: "accepted" });
    expect(room.deadline).toBe(room.lastStart + offset);
    room.advance(room.lastStart + offset);
    expect(room.view(late).round?.kind).toBe(offset < 0 ? "lobby" : undefined);
    expect(room.read(one).results).toHaveLength(1);
  });

  it.each([-500, 0])("decides whether to recruit from the last arrival despite a 600 ms body delay (%i ms)", offset => {
    const { room, one, two, id, logs, endsAt, late } = nearCutoff();
    room.advance(endsAt);
    expect(submit(room.state, id, one, room.pack, logs, endsAt)).toEqual({ receipt: "accepted" });
    const arrived = room.lastStart - 1000 + offset;
    const processed = arrived + 600;
    expect(room.advance(processed, undefined, arrived)).toBe(true);
    expect(submit(room.state, id, two, room.pack, logs, arrived)).toEqual({ receipt: "accepted" });
    expect(room.closedForEntry).toBe(offset === 0);
    expect(room.advance(room.lastStart + offset)).toBe(true);
    const view = room.view(late);
    expect(view.round?.kind).toBe(offset < 0 ? "lobby" : undefined);
    expect(view.temporary?.closed).toBe(offset === 0);
    expect(room.inviteDeadline).toBe(offset < 0 ? room.expiresAt : view.temporary?.closesAt);
    expect(room.read(one).results).toHaveLength(1);
  });

  it("closes admissions even without another submission, with no timer loop or effect on the game", () => {
    const { room, late, one, endsAt } = nearCutoff();
    room.advance(endsAt);
    room.advance(room.deadline);
    expect(room.view(late).temporary?.closed).toBe(true);
    expect(room.deadline).toBe(endsAt + 4000);
    room.advance(room.deadline);
    expect(room.deadline).toBe(endsAt + 5000);
    room.advance(room.deadline);
    expect(room.read(one).results).toHaveLength(1);
    expect(room.read(late).results).toEqual([]);
    expect(room.view(late).round).toBeNull();
  });

  it("keeps the fixed early reveal when everyone withdrew before collection", () => {
    const { room, one, two, id, endsAt } = nearCutoff();
    for (const player of [one, two]) {
      room.act(player, id, "leave", base + 5000, room.view(player).round!.seatVersion);
    }
    room.advance(endsAt);
    expect(room.deadline).toBe(endsAt + 2000);
    expect(room.closedForEntry).toBe(false);
    room.advance(room.deadline);
    expect(room.state.round).toMatchObject({ kind: "lobby", number: 2 });
  });

  it("advertises a playable original tab only while its connection remains live", () => {
    const { room, id, one, two } = nearCutoff();
    const other = room.viewer(one.member!.id, "copy", false);
    const elsewhere = () => room.view(other).round;
    room.connect(other, base + 5);
    expect(elsewhere()).toMatchObject({ participant: true, canPlay: false, playingElsewhere: true });
    const version = room.state.version;
    room.disconnect(one, base + 6);
    expect(room.state.version).toBeGreaterThan(version);
    expect(elsewhere()).not.toHaveProperty("playingElsewhere");
    room.disconnect(two, base + 8);
    room.connect(one, base + 10);
    expect(elsewhere()).toMatchObject({ playingElsewhere: true });
    room.act(one, id, "leave", base + 20, room.view(one).round!.seatVersion);
    expect(elsewhere()).not.toHaveProperty("playingElsewhere");
    expect(elsewhere()).toMatchObject({ receipt: "withdrawn" });
  });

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
    expect(room.view(one).temporary).toMatchObject({ missedStart: true, closed: true });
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

  it("distinguishes a missing player from an unready host on the actual start request", () => {
    const { room, host, one, two } = setup();
    const id = room.state.round!.id;
    room.connect(host, base);
    for (const player of [one, two]) {
      room.join(player, id, "さくら", base);
      room.act(player, id, "ready", base);
    }
    expect(room.view(host).round).toMatchObject({ canStart: true });
    room.disconnect(two, base + 1);
    expect(room.start(id, base + 2)).toBe("準備OKの人が2人必要です。");
    expect(room.view(host).round).toMatchObject({ count: 2, readyCount: 1 });
    room.connect(two, base + 3);
    room.act(two, id, "ready", base + 4);
    room.join(host, id, "主催者", base + 5);
    expect(room.start(id, base + 6)).toBe("自分の準備を待つか、待機を取り消してください。");
    expect(room.view(host).round).toMatchObject({ count: 3, readyCount: 2 });
  });

  it("measures readiness only once an ordinary host resolves a seat on another tab", () => {
    const meter = new LiveMeter("temporary", { waitUntil() {} }, async () => {});
    const { room, host, one, two } = setup(end, meter);
    const id = room.state.round!.id;
    room.connect(host, base);
    room.join(host, id, "主催者", base);
    room.disconnect(host, base + 1);
    const moved = room.viewer(host.member!.id, "new", true);
    room.connect(moved, base + 2);
    for (const player of [one, two]) {
      room.join(player, id, player.tab, base + 3);
      room.act(player, id, "ready", base + 4);
    }
    const lobby = room.view(moved).round;
    if (lobby?.kind !== "lobby") throw new Error("expected lobby");
    expect(lobby).toMatchObject({ readyCount: 2, seat: "elsewhere", canStart: false });
    room.checkReady(base + 4);
    expect(room.state.series?.firstReady).toBeUndefined();
    expect(room.remove(id, lobby.seatVersion!)).toBeUndefined();
    room.checkReady(base + 5);
    expect(room.state.series?.firstReady).toBe(base + 5);
  });

  it("confirms that the new host tab released its own seat, separately from removing a guest", () => {
    const { room, host, one } = setup();
    const id = room.state.round!.id;
    room.connect(host, base);
    room.join(host, id, "主催者", base);
    room.join(one, id, "部員", base);
    room.disconnect(host, base + 1);
    const next = room.viewer(host.member!.id, "new", true);
    room.connect(next, base + 2);
    const lobby = room.view(next).round;
    if (lobby?.kind !== "lobby") throw new Error("expected lobby");
    const [own, guest] = lobby.roster!;
    expect(room.remove(id, own.seatVersion!)).toBeUndefined();
    expect(room.view(next).temporary?.seatNotice).toBe("released");
    expect(room.remove(id, guest.seatVersion!)).toBeUndefined();
    expect(room.view(one).temporary?.seatNotice).toBe("removed");
    expect(room.join(next, id, undefined, base + 3)).toBeUndefined();
    expect(room.view(next).temporary?.seatNotice).toBeUndefined();
  });

  it.each(["expired", "disconnected"] as const)("keeps the reason for a lost seat through a pack change (%s)", reason => {
    const { room, one, two } = setup();
    const id = room.state.round!.id;
    expect(room.join(one, id, "太郎", base)).toBeUndefined();
    expect(room.act(one, id, "ready", base)).toBeUndefined();
    if (reason === "expired") room.act(one, id, "away", base);
    else room.disconnect(one, base);
    const now = base + (reason === "expired" ? 30000 : 10000);
    room.advance(now);
    expect(room.view(one).temporary?.seatNotice).toBe(reason);
    expect(room.changePack(id, academic.id)).toBeUndefined();
    const lobby = room.view(one).round!;
    expect(lobby.packId).toBe(academic.id);
    expect(room.view(one).temporary?.seatNotice).toBe(reason);
    expect(room.view(two).temporary?.seatNotice).toBeUndefined();
    expect(room.join(one, lobby.id, undefined, now)).toBeUndefined();
    expect(room.view(one).temporary?.seatNotice).toBeUndefined();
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
