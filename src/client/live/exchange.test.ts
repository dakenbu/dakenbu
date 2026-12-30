// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExchangeResult } from "../../shared/exchange";
import { sixConfig, sixExpected, sixPlayers, sixRecords } from "../../shared/exchange.test-helper";
import type { LiveClientMessage, LiveGame, LiveLobby, LiveResult, LiveServerMessage, LiveView } from "../../shared/room-live";
import { api, ApiError } from "../lib/api";
import * as exchangeClient from "./exchange";
import { ExchangePrompt } from "./ExchangePrompt";
import RoomLivePage from "./RoomLivePage";
import { LiveSession } from "./session";
import { pendingCreation, rememberCreation, TemporaryAccess } from "./temporary-access";
import TemporaryStart from "./TemporaryRoom";

class Socket {
  static OPEN = 1;
  static current: Socket;
  readyState = 1;
  packets: LiveClientMessage[] = [];
  onmessage?: (event: { data: string }) => void;
  onopen?: () => void;
  onclose?: (event: { code: number }) => void;
  constructor() { Socket.current = this; }
  send(data: string) { this.packets.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
  deliver(message: LiveServerMessage) { this.onmessage?.({ data: JSON.stringify(message) }); }
}

const slug = "x".repeat(22);
const info = { id: "match", count: 6, packId: "preset-ja-daily", title: "日常", number: 1 };
const pairs = [1, 2, 3].map(i => ({ blue: "青" + i, white: "白" + i }));
function lobby(confirmed = false, revision = 6): LiveLobby {
  return {
    ...info, kind: "lobby", seat: "here", seatVersion: 1, ready: true, readyCount: 6,
    expiresAt: Date.now() + 3600000, canStart: confirmed,
    roster: sixPlayers.map(({ name, team }, i) => ({ name, team, me: !i, ready: true, confirmed, seatVersion: i + 1 })),
    exchange: { ...sixConfig, mode: "wins", counts: { blue: 3, white: 3 }, revision,
      hostConfirmed: confirmed, pairs: confirmed ? pairs : undefined },
  };
}
function snapshot(round: LiveView["round"], owner = false, version = 1, result?: LiveResult) {
  const view: LiveView = {
    version, owner, round, result, nickname: round?.kind === "lobby" && round.seat ? "青1" : undefined,
    temporary: { expiresAt: Date.now() + 3600000, hasHistory: !!result, closed: round?.kind !== "lobby" },
  };
  return { view, now: Date.now() };
}
function match(participant = true): LiveGame {
  const startsAt = Date.now() + 4000;
  const endsAt = startsAt + 60000;
  return {
    ...info, kind: "game", startsAt, endsAt, canPlay: participant, participant, seatVersion: participant ? 1 : undefined,
    exchange: { ...sixConfig, team: participant ? "blue" : undefined,
      notice: { id: info.id + ".start", kind: "start", at: startsAt, expiresAt: endsAt, output: "screen" } },
  };
}
function standings(mode: keyof typeof sixExpected, revealedAt = Date.now()): LiveResult {
  const players = sixPlayers.map(({ memberId, name, team }) => ({ name, team, ...sixRecords.get(memberId)! }));
  const exchange: ExchangeResult = {
    ...sixConfig, mode, ...sixExpected[mode], players,
    notice: { id: info.id + ".result", kind: "result", at: revealedAt, expiresAt: revealedAt + 3600000, output: "screen" },
    pairs: mode === "wins" ? pairs.map((pair, i) => ({ ...pair, outcome: i === 2 ? "white" : "blue" })) : undefined,
  };
  return {
    ...info, participant: true, receipt: "accepted", total: 480, revealedAt, exchange,
    rows: players.map(({ name, ...p }, i) => ({ name, rank: i + 1, score: p.status === "accepted" ? p.score : 0,
      correctKeys: 90, accuracy: 100, me: !i })),
  };
}

let root: Root;
let host: HTMLDivElement;
const find = (selector: string) => host.querySelector<HTMLInputElement>(selector)!;
const button = (label: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === label);
function matchupRows(root: Element) {
  const table = root.querySelector<HTMLTableElement>("table.exchange-matchups")!;
  expect(table?.caption?.textContent).toBe("対戦表");
  expect(Array.from(table.querySelectorAll("thead th[scope=col][data-exchange-team]"),
    el => [el.getAttribute("data-exchange-team"), el.textContent])).toEqual([["blue", "青"], ["white", "白"]]);
  const body = table.tBodies[0];
  expect(body.querySelector(".exchange-team")).toBeNull();
  expect(body.textContent).not.toMatch(/青の勝ち|白の勝ち/);
  return Array.from(body.rows, row => Array.from(row.cells, cell => cell.textContent));
}
const click = (label: string) => act(async () => { button(label)!.click(); });
const deliver = (state: ReturnType<typeof snapshot>) => act(async () => Socket.current.deliver({ type: "state", ...state }));
async function visit(first: ReturnType<typeof snapshot>) {
  if (first.view.owner) new TemporaryAccess(slug, "original");
  vi.mocked(api.temporary).mockResolvedValueOnce({ ticket: "initial" });
  await act(async () => root.render(createElement(RoomLivePage, { slug, temporary: true })));
  await deliver(first);
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("WebSocket", Socket);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(api, "temporary").mockRejectedValue(new ApiError("未設定", 400));
  history.replaceState(null, "", "/live");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  rememberCreation();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(["total", "wins", "relay", "series"] as const)("keeps %s settings through invitation selection and validates the deadline", async mode => {
  await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
  await act(async () => find('[aria-label="交流戦を開く"]').click());
  await act(async () => find('[name=mode][value=' + mode + ']').click());
  const size = find("[name=teamSize]");
  await act(async () => {
    size.value = "2";
    size.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const deadline = find("[name=signupMinutes]");
  const setMinutes = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(deadline, value);
    deadline.dispatchEvent(new Event("input", { bubbles: true }));
  });
  for (const invalid of ["", "0", "1.5", "61"]) {
    await setMinutes(invalid);
    await click("招待方法へ");
    expect(deadline.checkValidity()).toBe(false);
    expect(history.state.liveStep).toBe("exchange");
  }
  await setMinutes("20");
  await click("招待方法へ");
  expect(host.textContent).toContain("各2人");
  expect(host.textContent).toContain("20分後");
  if (mode === "relay") {
    expect(host.textContent).toContain("打鍵リレー・各2人・2分3秒");
    expect(host.textContent).toContain("累計の変化から個人の得点も分かります");
  }
  if (mode === "series") {
    expect(host.textContent).toContain("3戦マッチ・各2人・60秒×3戦・休憩各5分");
    expect(host.textContent).toContain("20分後までに第1戦を開始");
    expect(host.textContent).toContain("募集や休憩、結果の表示中に主催者との通信が2分間途絶えた場合も終了");
  } else expect(host.textContent).toContain("募集中や結果発表後に主催者との通信が2分間途絶えた場合も終了");
  await act(async () => find("[name=method][value=link]").click());
  await click("交流戦を作る");
  expect(api.temporary).toHaveBeenCalledWith("create", expect.objectContaining({
    method: "link", packId: info.packId, exchange: { mode, teamSize: 2, signupMinutes: 20 },
  }), expect.any(AbortSignal));
  expect(location.search).toBe("");
});

it("keeps the relay choice on reload and discloses the anchor limit", async () => {
  history.replaceState({ liveStep: "exchange", liveParent: "choice",
    liveExchange: { mode: "relay", teamSize: 3, signupMinutes: 60 } }, "");
  await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
  expect(find("[name=mode]:checked").value).toBe("relay");
  expect(host.textContent).toContain("全3区間を3分6秒");
  expect(host.textContent).toContain("作成から57分44秒");
  await click("招待方法へ");
  expect(host.textContent).toContain("57分44秒後まで");
});

async function select(name: string, value: number) {
  const input = find(`[name=${name}]`);
  await act(async () => {
    input.value = String(value);
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

it("keeps fixed words when resizing and sends only the selected relay format", async () => {
  await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
  await act(async () => find('[aria-label="交流戦を開く"]').click());
  await act(async () => find("[name=mode][value=relay]").click());
  expect(find("[name=wordsPerLeg]")).toBeNull();
  await act(async () => find("[name=relayFormat][value=fixed]").click());
  expect(find("[name=wordsPerLeg]").value).toBe("10");
  expect(host.textContent).toContain("1人10題・チーム計30題・最長7分36秒");
  await select("wordsPerLeg", 2);
  await select("teamCount", 4);
  await select("teamSize", 2);
  expect(find("[name=wordsPerLeg]").value).toBe("2");
  expect(host.textContent).toContain("チーム計4題・最長2分3秒");
  await act(async () => find("[name=relayFormat][value=timed]").click());
  expect(history.state.liveExchange).not.toHaveProperty("wordsPerLeg");
  await click("招待方法へ");
  await act(async () => find("[name=method][value=link]").click());
  await click("交流戦を作る");
  expect(api.temporary).toHaveBeenCalledWith("create", expect.objectContaining({
    exchange: { mode: "relay", teamCount: 4, teamSize: 2, signupMinutes: 15 },
  }), expect.any(AbortSignal));
});

it("restores the fixed format on reload and shows the shortened start deadline before opening", async () => {
  const exchange = { mode: "relay", teamSize: 10, wordsPerLeg: 20, signupMinutes: 60 };
  history.replaceState({ liveStep: "exchange", liveParent: "choice", liveExchange: exchange }, "");
  await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
  expect(find("[name=relayFormat]:checked").value).toBe("fixed");
  expect(host.textContent).toContain("チーム計200題・最長50分27秒");
  expect(host.textContent).toContain("9分29秒後まで");
  await click("招待方法へ");
  expect(host.textContent).toContain("固定題数リレー・各10人・1人20題");
  expect(host.textContent).toContain("9分29秒後まで");
  await act(async () => find("[name=method][value=link]").click());
  await click("交流戦を作る");
  expect(api.temporary).toHaveBeenCalledWith("create", expect.objectContaining({ exchange }), expect.any(AbortSignal));
});

it("discloses the fixed relay rules before a guest applies", async () => {
  const initial = lobby();
  await visit(snapshot({ ...initial, roster: undefined, seat: null, count: 2,
    exchange: { ...initial.exchange!, mode: "relay", wordsPerLeg: 2, counts: { blue: 1, white: 1 } } }));
  for (const detail of ["1人2題・チーム計6題・最長3分6秒", "合図の4秒後", "3秒後に交代",
    "往復通信時間の中央値", "直近5回まで", "最大100ミリ秒", "計測が3回未満", "開始通知が届かない場合は補正しません",
    "合計が短いチームの勝ち", "確認待ちは含みません", "未完走", "個人の速さ"]) {
    expect(host.textContent).toContain(detail);
  }
  expect(host.textContent).not.toMatch(/1人60秒|合図の10秒後|合計得点/);
});

it("offers exactly the 18 multi-team fields and returns to two teams for a simultaneous match", async () => {
  await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
  await act(async () => find('[aria-label="交流戦を開く"]').click());
  expect(find("[name=teamCount]")).toBeNull();
  await act(async () => find("[name=mode][value=relay]").click());
  await select("teamSize", 10);
  for (const [index, max] of [6, 5, 4, 3, 2, 2, 2, 2].entries()) {
    const count = index + 3;
    await select("teamCount", count);
    const sizes = Array.from(host.querySelectorAll<HTMLOptionElement>("[name=teamSize] option"), el => Number(el.value));
    expect(sizes).toEqual(Array.from({ length: max - 1 }, (_, i) => i + 2));
    expect(find("[name=teamSize]").value).toBe(String(max));
    expect(host.textContent).toContain(`${count}チーム各${max}人、計${count * max}人`);
  }
  expect(Array.from(host.querySelectorAll(".exchange-team"), el => el.textContent))
    .toEqual(["白", "青", "赤", "緑", "橙", "紫", "水色", "桃", "金", "黒"]);
  await act(async () => find("[name=mode][value=wins]").click());
  expect(find("[name=teamCount]")).toBeNull();
  expect(history.state.liveExchange).toEqual({ mode: "wins", teamSize: 2, signupMinutes: 15 });
  expect(host.querySelectorAll(".exchange-team")).toHaveLength(2);
});

it("preserves the field and disclosures from settings through creation", async () => {
  const exchange = { mode: "relay", teamCount: 4, teamSize: 5, signupMinutes: 60 };
  history.replaceState({ liveStep: "exchange", liveParent: "choice", liveExchange: exchange }, "");
  await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
  expect(find("[name=teamCount]").value).toBe("4");
  await click("招待方法へ");
  expect(host.textContent).toContain("打鍵リレー・4チーム・各5人・5分12秒");
  expect(host.textContent).toContain("55分38秒後まで");
  expect(host.textContent).toContain("進行専任の主催者は点差の基準を選べます");
  expect(host.textContent).toContain("同時優勝");
  expect(host.textContent).not.toContain("引き分け");
  await act(async () => find("[name=method][value=link]").click());
  await click("交流戦を作る");
  expect(api.temporary).toHaveBeenCalledWith("create", expect.objectContaining({ exchange }), expect.any(AbortSignal));
});

it("keeps a red seat available when the first two teams have filled and identifies a late conflict", async () => {
  const initial = lobby();
  const exchange = { ...initial.exchange!, mode: "relay" as const, teamCount: 3, teamSize: 2,
    counts: { blue: 2, white: 2, red: 0 }, occupied: { blue: [1, 2], white: [1, 2], red: [] } };
  const vacant = { ...initial, roster: undefined, seat: null, count: 4, exchange };
  await visit(snapshot(vacant));
  expect(host.textContent).toContain("全チームの累計と順位、自チームからの点差");
  expect(find("[name=team][value=blue]").disabled).toBe(true);
  find("[name=nickname]").value = "あかね";
  await act(async () => find("[name=team][value=red]").click());
  await select("leg", 1);
  expect(button("参加して待機")!.disabled).toBe(false);
  await deliver(snapshot({ ...vacant, count: 5, exchange: { ...exchange,
    counts: { ...exchange.counts, red: 1 }, occupied: { ...exchange.occupied, red: [1] } } }, false, 2));
  expect(button("参加して待機")!.disabled).toBe(true);
  expect(host.textContent).toContain("この区間は埋まりました");
  await select("leg", 2);
  await click("参加して待機");
  expect(Socket.current.packets.at(-1)).toEqual({ type: "join", id: info.id, nickname: "あかね", team: "red", leg: 2 });
});

it("requires an available, explicitly chosen leg and never changes it for a player", async () => {
  const initial = lobby();
  const vacant = { ...initial, roster: undefined, seat: null, count: 2,
    exchange: { ...initial.exchange!, mode: "relay" as const, counts: { blue: 1, white: 1 },
      occupied: { blue: [2], white: [3] } } };
  await visit(snapshot(vacant));
  expect(host.querySelector("#exchange-roster, bdi")).toBeNull();
  expect(host.textContent).toContain("カウントダウンが始まるまでに準備が済んでいなければ欠場");
  expect(host.textContent).toContain("速報の得点はミスで下がります");
  expect(find("[name=leg]").disabled).toBe(true);
  find("[name=nickname]").value = "すみれ";
  await act(async () => find("[name=team][value=blue]").click());
  expect(button("参加して待機")!.disabled).toBe(true);
  expect(find('[name=leg] option[value="2"]').disabled).toBe(true);
  const choose = (leg: string) => act(async () => {
    find("[name=leg]").value = leg;
    find("[name=leg]").dispatchEvent(new Event("change", { bubbles: true }));
  });
  await choose("1");
  expect(button("参加して待機")!.disabled).toBe(false);
  await deliver(snapshot({ ...vacant, count: 3, exchange: { ...vacant.exchange, counts: { blue: 2, white: 1 },
    occupied: { blue: [2, 1], white: [3] } } }, false, 2));
  expect(host.textContent).toContain("この区間は埋まりました");
  expect(button("参加して待機")!.disabled).toBe(true);
  await act(async () => find("[name=team][value=white]").click());
  expect(find("[name=leg]").value).toBe("");
  expect(button("参加して待機")!.disabled).toBe(true);
  await choose("2");
  await click("参加して待機");
  expect(Socket.current.packets.at(-1)).toEqual({ type: "join", id: info.id, nickname: "すみれ", team: "white", leg: 2 });
});

it("shows the relay in running order and confirms the same roster revision", async () => {
  const seats = lobby(false, 17);
  seats.exchange!.mode = "relay";
  seats.roster!.forEach((row, i) => { row.leg = [3, 1, 2][i % 3]; });
  await visit(snapshot(seats));
  const list = find('[aria-labelledby="exchange-roster"]');
  expect(list.textContent).toContain("第1区青2");
  expect(Array.from(list.querySelectorAll("bdi"), el => el.textContent)).toEqual(["青2", "青3", "青1", "白2", "白3", "白1"]);
  expect(host.textContent).toContain("自分　青 第3区");
  await click("名簿を確認");
  expect(api.temporary).toHaveBeenCalledWith(slug + "/confirm", expect.objectContaining({ revision: 17 }), expect.any(AbortSignal));
});

it("returns an unresolved creation to its exchange settings without saving the passphrase or creating a practice", async () => {
  const exchange = { mode: "wins", teamSize: 5, signupMinutes: 17 };
  const packId = "preset-ja-academic";
  history.replaceState({ liveStep: "invite", liveParent: "exchange", livePack: packId, liveExchange: exchange }, "");
  vi.mocked(api.temporary).mockRejectedValueOnce(new Error("lost response")).mockResolvedValueOnce({ absent: true });
  await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
  find("[name=passcode]").value = "仮の合言葉";
  await click("交流戦を作る");
  const pending = pendingCreation();
  expect(pending?.exchange).toEqual({ ...exchange, packId });
  expect(JSON.stringify(sessionStorage)).not.toContain("仮の合言葉");
  history.replaceState({ liveStep: "choice" }, "");
  await act(async () => { window.dispatchEvent(new Event("pageshow")); });
  await click("作成結果を確認する");
  await click("作成結果を確認する");
  expect(api.temporary).toHaveBeenLastCalledWith("recover", { key: pending!.key }, expect.any(AbortSignal));
  expect(api.temporary).toHaveBeenCalledTimes(2);
  expect(pendingCreation()).toBeUndefined();
  expect(history.state.liveStep).toBe("exchange");
  expect(find("[name=mode]:checked").value).toBe("wins");
  expect(find("[name=teamSize]").value).toBe("5");
  expect(find("[name=pack]:checked").value).toBe(packId);
  expect(find("[name=signupMinutes]").value).toBe("17");
});

it.each([0, 61, 1.5])("restores the other settings while a draft deadline of %s is invalid", async signupMinutes => {
  history.replaceState({ liveStep: "exchange", liveParent: "choice", livePack: "preset-ja-academic",
    liveExchange: { mode: "wins", teamSize: 5, signupMinutes } }, "");
  await act(async () => root.render(createElement(TemporaryStart, { signedIn: false })));
  expect(find("[name=mode]:checked").value).toBe("wins");
  expect(find("[name=teamSize]").value).toBe("5");
  expect(find("[name=pack]:checked").value).toBe("preset-ja-academic");
  expect(find("[name=signupMinutes]").value).toBe(signupMinutes ? String(signupMinutes) : "");
  await click("招待方法へ");
  expect(history.state.liveStep).toBe("exchange");
});

it("tells invitees how long the three games and both breaks take before they join", async () => {
  const initial = lobby();
  await visit(snapshot({ ...initial, roster: undefined, seat: null, count: 4,
    exchange: { ...initial.exchange!, mode: "series", counts: { blue: 2, white: 2 } } }));
  expect(host.textContent).toContain("各3人・60秒×3戦・休憩各5分");
  expect(host.textContent).toContain("までに第1戦を開始");
  expect(host.textContent).not.toContain("1回限り");
  expect(host.textContent).toContain("選手交代はできません");
  expect(host.textContent).toContain("殊勲賞");
});

it("drops the chosen team when the host switches to practice before signup", async () => {
  const initial = lobby();
  const vacant = { ...initial, roster: undefined, seat: null, count: 4,
    exchange: { ...initial.exchange!, counts: { blue: 2, white: 2 } } };
  await visit(snapshot(vacant));
  find("[name=nickname]").value = "ふじ";
  await act(async () => find("[name=team][value=blue]").click());
  await deliver(snapshot({ ...vacant, id: "practice", count: 0, readyCount: 0, exchange: undefined }, false, 2));
  expect(host.querySelector("[name=team]")).toBeNull();
  await click("参加して待機");
  expect(Socket.current.packets.at(-1)).toEqual({ type: "join", id: "practice", nickname: "ふじ" });
});

it("asks for a team before joining, with no automatic switch when the chosen side fills", async () => {
  const initial = lobby();
  const vacant = { ...initial, roster: undefined, seat: null, count: 4,
    exchange: { ...initial.exchange!, counts: { blue: 2, white: 2 } } };
  await visit(snapshot(vacant));
  expect(host.textContent).not.toContain("青1");
  for (const team of ["blue", "white"]) {
    const choice = find(`input[name=team][value=${team}]`).closest("label");
    expect(choice?.querySelector(".exchange-team")?.getAttribute("data-exchange-team")).toBe(team);
  }
  expect(host.textContent).toContain("全員が名簿を確認すると、開始前に対戦表も共有します。");
  expect(host.textContent).toContain("主催者と出場者だけ");
  expect(host.textContent).toContain("引き分け");
  find("[name=nickname]").value = "ふじ";
  expect(button("参加して待機")!.disabled).toBe(true);
  await act(async () => find("[name=team][value=blue]").click());
  expect(button("参加して待機")!.disabled).toBe(false);
  await deliver(snapshot({ ...vacant, count: 5, exchange: { ...vacant.exchange, counts: { blue: 3, white: 2 } } }, false, 2));
  expect(button("参加して待機")!.disabled).toBe(true);
  expect(find("[name=team][value=white]").checked).toBe(false);
  await act(async () => find("[name=team][value=white]").click());
  await click("参加して待機");
  expect(Socket.current.packets.at(-1)).toEqual({ type: "join", id: info.id, nickname: "ふじ", team: "white" });
});

it.each([true, false])("reports a lost team place once and clears it when a seat opens (host %s)", async owner => {
  const full = lobby();
  const vacant = { ...full, roster: owner ? full.roster?.slice(1, 5) : undefined, seat: null, count: 4,
    readyCount: 4, exchange: { ...full.exchange!, counts: { blue: 2, white: 2 } } };
  await visit(snapshot(vacant, owner));
  if (owner) await click("自分も打つ");
  find("[name=nickname]").value = "受付";
  await act(async () => find("[name=team][value=blue]").click());
  await click("参加して待機");
  await deliver(snapshot({ ...vacant, count: 5, exchange: { ...vacant.exchange, counts: { blue: 3, white: 2 } } }, owner, 2));
  await act(async () => Socket.current.deliver({
    type: "error", id: info.id, phase: "lobby", version: 2, op: "join", message: "青は満員です。",
  }));
  expect(host.textContent?.match(/青は満員です/g)).toHaveLength(1);
  expect(button("参加して待機")!.disabled).toBe(true);
  await deliver(snapshot(vacant, owner, 3));
  expect(host.textContent).not.toContain("満員");
  expect(button("参加して待機")!.disabled).toBe(false);
});

it.each([true, false])("separates roster confirmation from readiness and rejects a stale press (host %s)", async owner => {
  await visit(snapshot(lobby(), owner));
  expect(host.textContent).toContain("準備OK");
  expect(host.textContent).not.toContain("対戦表");
  expect(button("交流戦をスタート")?.disabled).toBe(owner ? true : undefined);
  const confirm = button("名簿を確認")!;
  confirm.dispatchEvent(new MouseEvent("pointerdown", { button: 0, bubbles: true }));
  await deliver(snapshot(lobby(false, 8), owner, 2));
  await click("名簿を確認");
  expect(host.textContent).toContain("名簿が変わりました");
  expect(api.temporary).toHaveBeenCalledTimes(1);
  vi.mocked(api.temporary).mockResolvedValueOnce(snapshot(lobby(true, 8), owner, 3));
  await click("名簿を確認");
  expect(api.temporary).toHaveBeenLastCalledWith(slug + "/confirm",
    expect.objectContaining({ id: info.id, revision: 8 }), expect.any(AbortSignal));
  expect(button("名簿を確認")).toBeUndefined();
  expect(host.textContent).toContain("対戦表");
  expect(matchupRows(host)).toEqual(pairs.map(({ blue, white }) => [blue, "対", white]));
  if (owner) {
    expect(button("交流戦をスタート")!.disabled).toBe(false);
    button("交流戦をスタート")!.dispatchEvent(new MouseEvent("pointerdown", { button: 0, bubbles: true }));
    await deliver(snapshot(lobby(true, 10), true, 4));
    await click("交流戦をスタート");
    expect(host.textContent).toContain("名簿が変わりました");
    expect(api.temporary).toHaveBeenCalledTimes(2);
    vi.mocked(api.temporary).mockResolvedValueOnce(snapshot(match(), true, 5));
    await click("交流戦をスタート");
    expect(api.temporary).toHaveBeenLastCalledWith(slug + "/start",
      expect.objectContaining({ id: info.id, revision: 10 }), expect.any(AbortSignal));
  }
});

it("requires explicit approval to cancel an incomplete match, then asks everyone to reapply", async () => {
  const full = lobby();
  const incomplete = { ...full, count: 5, readyCount: 5, roster: full.roster!.slice(0, 5),
    exchange: { ...full.exchange!, counts: { blue: 3, white: 2 } } };
  await visit(snapshot(incomplete, true));
  expect(button("名簿を確認")).toBeUndefined();
  await click("全体練習に切り替える");
  expect(host.textContent).toContain("全員の申し込みを取り消します");
  await click("キャンセル");
  expect(api.temporary).toHaveBeenCalledTimes(1);
  await click("全体練習に切り替える");
  await deliver(snapshot({ ...incomplete, exchange: { ...incomplete.exchange, revision: 8 } }, true, 2));
  expect(button("交流戦を取りやめて募集する")).toBeUndefined();
  await click("全体練習に切り替える");
  vi.mocked(api.temporary).mockResolvedValueOnce(snapshot({ ...full, id: "practice", seat: null, count: 0,
    roster: [], readyCount: 0, ready: false, exchange: undefined }, true, 3));
  await click("交流戦を取りやめて募集する");
  expect(api.temporary).toHaveBeenLastCalledWith(slug + "/practice",
    expect.objectContaining({ id: info.id, revision: 8 }), expect.any(AbortSignal));
  expect(host.textContent).toContain("改めてお申し込みください");
  expect(button("準備OKの人でスタート")!.disabled).toBe(true);
  expect(Socket.current.packets.some(p => p.type === "join")).toBe(false);
});

it("shows the current draw after reconnect, then removes it and requires confirmation on a revised roster", async () => {
  await visit(snapshot(lobby(true)));
  const sides = () => Array.from(host.querySelectorAll("h3[data-exchange-team]"), el => el.getAttribute("data-exchange-team"));
  expect(sides()).toEqual(["blue", "white"]);
  expect(host.textContent).toContain("自分の対戦相手　白 白1");
  const previous = Socket.current;
  vi.mocked(api.temporary).mockResolvedValueOnce({ ticket: "retry" });
  await act(async () => previous.onclose?.({ code: 1006 }));
  expect(host.textContent).not.toMatch(/白1|対戦表/);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(Socket.current).not.toBe(previous);
  await deliver(snapshot(lobby(true), false, 2));
  expect(sides()).toEqual(["blue", "white"]);
  expect(host.textContent).toContain("自分の対戦相手　白 白1");
  await deliver(snapshot(lobby(false, 8), false, 3));
  expect(host.textContent).not.toMatch(/自分の対戦相手|対戦表/);
  expect(button("名簿を確認")!.disabled).toBe(false);
});

it("transfers an existing seat without selecting a second team and reports a missed start", async () => {
  await visit(snapshot({ ...lobby(), seat: "elsewhere", seatVersion: 42 }));
  expect(button("名簿を確認")).toBeUndefined();
  await click("このタブに移す");
  expect(Socket.current.packets.at(-1)).toEqual({ type: "transfer", id: info.id, seatVersion: 42 });
  await deliver(snapshot(lobby(), false, 2));
  expect(button("名簿を確認")!.disabled).toBe(false);
  await act(async () => Socket.current.deliver({ type: "deleted", missedStart: true }));
  expect(host.textContent).toContain("交流戦は不成立");
  expect(host.textContent).not.toContain("青1");
});

it("restricts notices to the authorized phase, audience and output", () => {
  const game = match();
  const { startsAt, endsAt } = game;
  const { view } = snapshot(game);
  const { currentExchangeNotice } = exchangeClient;
  expect(currentExchangeNotice(view, startsAt - 1)).toBeUndefined();
  expect(currentExchangeNotice(view, startsAt)).toEqual(game.exchange!.notice);
  expect(currentExchangeNotice(view, endsAt)).toBeUndefined();
  expect(currentExchangeNotice(snapshot(match(false)).view, startsAt)).toBeUndefined();
  expect(currentExchangeNotice(snapshot(match(false), true).view, startsAt)?.kind).toBe("start");
  // Simulate an out-of-contract notice arriving on the wire.
  Object.assign(game.exchange!.notice!, { output: "common" });
  expect(currentExchangeNotice(view, startsAt)).toBeUndefined();
  const revealAt = endsAt + 5000;
  const result = standings("total", revealAt);
  const published = snapshot(null, false, 2, result).view;
  expect(currentExchangeNotice(published, revealAt - 1)).toBeUndefined();
  expect(currentExchangeNotice(published, revealAt)).toEqual(result.exchange!.notice);
  expect(currentExchangeNotice(published, revealAt + 3600000)).toBeUndefined();
  expect(currentExchangeNotice({ ...published, round: game }, revealAt)).toBeUndefined();
  result.participant = false;
  expect(currentExchangeNotice(published, revealAt)).toBeUndefined();
  result.participant = true;
  Object.assign(result.exchange!.notice, { output: "common" });
  expect(currentExchangeNotice(published, revealAt)).toBeUndefined();
});

it.each(["retry", "leave", "practice"])("waits for the exchange keyboard and rechecks the current seat on %s", async change => {
  let loaded!: (value: typeof ExchangePrompt) => void;
  let failed!: (error: Error) => void;
  const pending = new Promise<typeof ExchangePrompt>((resolve, reject) => { loaded = resolve; failed = reject; });
  const load = vi.spyOn(exchangeClient, "loadExchangePrompt").mockReturnValueOnce(pending)
    .mockResolvedValue(ExchangePrompt);
  vi.mocked(api.temporary).mockResolvedValueOnce({ ticket: "initial" });
  const session = new LiveSession(slug, true);
  const unmount = session.mount();
  try {
    await vi.advanceTimersByTimeAsync(0);
    const socket = Socket.current;
    socket.onopen?.();
    socket.deliver({ type: "pack", id: info.id, version: 1, words: [{ id: "one", display: "a", reading: "a" }] });
    const here = { ...lobby(), ready: false };
    socket.deliver({ type: "state", ...snapshot(here) });
    for (let i = 0; i < 4; i++) socket.deliver({ type: "pong", sent: performance.now(), now: Date.now() });
    expect(load).toHaveBeenCalledOnce();
    const ready = () => socket.packets.filter(p => p.type === "ready");
    expect(ready()).toHaveLength(0);
    if (change === "retry") {
      failed(new Error("load failure"));
      await vi.advanceTimersByTimeAsync(0);
      expect(session.snapshot().paused).toBe(true);
      expect(session.snapshot().issue).toContain("開始前にページを再読み込み");
      expect(ready()).toHaveLength(0);
      session.resume();
      await vi.advanceTimersByTimeAsync(0);
      expect(session.snapshot().issue).toBeUndefined();
      expect(ready()).toEqual([{ type: "ready", id: info.id }]);
    } else {
      const next = change === "leave" ? { ...here, seat: null } : { ...here, id: "practice", seat: null, exchange: undefined };
      socket.deliver({ type: "state", ...snapshot(next, false, 2) });
      loaded(ExchangePrompt);
      await vi.advanceTimersByTimeAsync(0);
      expect(ready()).toHaveLength(0);
    }
  } finally {
    unmount();
  }
});

function seriesSnapshot(version: number, final = false) {
  const next = { ...lobby(true), id: "next", number: 2, seat: null, seatVersion: undefined,
    count: 0, readyCount: 0, ready: false, canStart: false, roster: [] };
  next.exchange = { ...next.exchange!, mode: "series", pairs: undefined };
  const result = standings("total");
  result.exchange!.mode = "series";
  result.number = final ? 3 : 1;
  const state = snapshot(final ? null : next, false, version, result);
  const { values, outcome } = result.exchange!;
  state.view.temporary!.closed = true;
  state.view.series = {
    values, noRecord: [], rounds: Array.from({ length: result.number }, () => ({ values, outcome, noRecord: [] })),
    me: "青1", roster: sixPlayers.map(({ name, team }) => ({ name, team, state: "pending" })),
    resumeAt: final ? undefined : Date.now() + 300000, outcome: final ? outcome : undefined,
    awards: { mvps: [{ team: "white", name: "白1", scores: [100, 200, 300], total: 600 }], comebacks: [] },
  };
  return state;
}

it("limits the next game to a fresh confirmation by the original entrant without a new name or team", async () => {
  vi.mocked(api.temporary).mockResolvedValueOnce({ ticket: "initial" });
  const session = new LiveSession(slug, true);
  const unmount = session.mount();
  try {
    await vi.advanceTimersByTimeAsync(0);
    const socket = Socket.current;
    const joins = () => socket.packets.filter(p => p.type === "join");
    const owner = seriesSnapshot(1);
    owner.view.owner = true;
    delete owner.view.series!.me;
    socket.deliver({ type: "state", ...owner });
    session.requestSeat("next");
    expect(joins()).toEqual([]);
    socket.deliver({ type: "state", ...seriesSnapshot(2) });
    expect(session.snapshot().view?.series?.awards).toBeUndefined();
    expect(session.snapshot().view?.result?.number).toBe(1);
    session.requestSeat(info.id);
    session.requestSeat("next", "代打");
    session.requestSeat("next", undefined, undefined, "white");
    session.requestSeat("next", undefined, undefined, undefined, 2);
    expect(joins()).toEqual([]);
    session.requestSeat("next");
    session.requestSeat("next");
    expect(joins()).toEqual([{ type: "join", id: "next" }]);
  } finally {
    unmount();
  }
});

it("scrolls to each new result once, even if access is rechecked in the middle of a break", async () => {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  const scrolled = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: function (this: HTMLElement) {
    if (this.matches(".series-board")) scrolled();
  } });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 1500, 420, 740));
  try {
    await visit(seriesSnapshot(1));
    expect(scrolled).toHaveBeenCalledOnce();
    const rechecking = seriesSnapshot(2);
    delete rechecking.view.series;
    await deliver(rechecking);
    expect(find(".series-board")).toBeNull();
    await deliver(seriesSnapshot(3));
    expect(find(".series-board")).not.toBeNull();
    expect(scrolled).toHaveBeenCalledOnce();
    await deliver(seriesSnapshot(4, true));
    expect(scrolled).toHaveBeenCalledTimes(2);
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

it.each(["folded", "expanded", "refolded", "wheel", "pointerdown", "touchmove", "keydown", "beforeState"])(
  "restores only the same score sheet after reauthorization and respects input during loading (%s)", async mode => {
  const first = seriesSnapshot(1);
  await visit(first);
  const history = '[aria-label="3戦マッチの履歴"]';
  const sheet = () => find(history + " section[aria-labelledby]");
  const list = () => sheet().querySelector(".live-ranking")!.parentElement!;
  const expanded = mode === "expanded";
  const intervened = !["expanded", "folded", "refolded"].includes(mode);
  const scroll = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
  let top = -150;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, top, 500, 600));
  vi.mocked(api.temporary).mockResolvedValueOnce({ results: [first.view.result!] });
  await click("各戦の個人得点表");
  await act(async () => find(history + " button[aria-expanded=false]").click());
  expect(sheet()).not.toBeNull();
  if (expanded) await click("6人の番付を広げる");
  else {
    list().scrollTop = 141;
    list().dispatchEvent(new Event("scroll"));
  }
  window.dispatchEvent(new Event("scroll"));
  if (mode === "refolded") {
    expect(list().scrollTop).toBe(141);
    await click("6人の番付を広げる");
    await click("番付をたたむ");
    expect(list().scrollTop).toBe(0);
  }
  const rechecking = seriesSnapshot(2);
  delete rechecking.view.series;
  await deliver(rechecking);
  expect(sheet()).toBeNull();
  if (mode === "beforeState") window.dispatchEvent(new KeyboardEvent("keydown", { key: "Home" }));
  top = 1300;
  let authorize!: () => void;
  vi.mocked(api.temporary).mockReturnValueOnce(new Promise(resolve => {
    authorize = () => resolve({ results: [first.view.result!] });
  }));
  await deliver(seriesSnapshot(3));
  expect(sheet()).toBeNull();
  expect(scroll).not.toHaveBeenCalled();
  if (intervened && mode !== "beforeState") window.dispatchEvent(new Event(mode));
  await act(async () => authorize());
  expect(sheet()).not.toBeNull();
  expect(list().scrollTop).toBe(expanded || mode === "refolded" ? 0 : 141);
  expect(!!button("番付をたたむ")).toBe(expanded);
  if (intervened) expect(scroll).not.toHaveBeenCalled();
  else expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 1450, behavior: "instant" });

  // Keep a reader's selection, but show the new announcement first.
  top = -100;
  window.dispatchEvent(new Event("scroll"));
  const final = seriesSnapshot(4, true);
  final.view.result!.id = "third";
  vi.mocked(api.temporary).mockResolvedValueOnce({ results: [final.view.result!, first.view.result!] });
  await deliver(final);
  expect(sheet()).not.toBeNull();
  expect(scroll).toHaveBeenCalledTimes(intervened ? 0 : 1);
  expect(list().scrollTop).toBe(0);
  expect(button("番付をたたむ")).toBeUndefined();
});

it.each(["game", "cancelled"] as const)("keeps the director's open ranking in the %s phase", async phase => {
  const state = (version: number, changed = false) => {
    const current = seriesSnapshot(version);
    current.view.owner = true;
    delete current.view.series!.me;
    if (changed) {
      delete current.view.series!.resumeAt;
      if (phase === "cancelled") {
        current.view.round = null;
        current.view.series!.cancelled = true;
      } else {
        const game = match(false);
        current.view.round = { ...game, id: "next", number: 2, exchange: { ...game.exchange!, mode: "series" } };
        delete current.view.result;
      }
    }
    return current;
  };
  const first = state(1);
  const response = { results: [first.view.result!] };
  await visit(first);
  let top = -150;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, top, 500, 600));
  const scroll = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
  const panel = '[aria-label="3戦マッチの履歴"]';
  const list = () => find(panel + " .live-ranking").parentElement!;
  vi.mocked(api.temporary).mockResolvedValueOnce(response);
  await click("各戦の個人得点表");
  await act(async () => find(panel + " button[aria-expanded=false]").click());
  await click("6人の番付を広げる");
  await deliver(state(2, true));
  expect(button("番付をたたむ")).toBeDefined();
  expect(scroll).not.toHaveBeenCalled();
  for (const [version, folded] of [[3, false], [5, true]] as const) {
    if (folded) await click("番付をたたむ");
    top = -150;
    list().scrollTop = folded ? 114 : 0;
    window.dispatchEvent(new Event("scroll"));
    const hidden = state(version, true);
    delete hidden.view.series;
    await deliver(hidden);
    expect(find(panel)).toBeNull();
    top = 1030;
    vi.mocked(api.temporary).mockResolvedValueOnce(response);
    await deliver(state(version + 1, true));
    expect(!!button("番付をたたむ")).toBe(!folded);
    expect(list().scrollTop).toBe(folded ? 114 : 0);
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 1180, behavior: "instant" });
    scroll.mockClear();
  }
});

it("requires final standings and current authority before showing awards and clears them when either is lost", async () => {
  await visit(seriesSnapshot(1, true));
  const mvp = () => find("[data-series-award=mvp]")?.textContent;
  expect(mvp()).toContain("白1");
  const early = seriesSnapshot(2, true);
  early.view.result!.revealedAt += 1;
  await deliver(early);
  expect(mvp()).toBeUndefined();
  const mismatch = seriesSnapshot(3, true);
  mismatch.view.result!.number = 2;
  await deliver(mismatch);
  expect(mvp()).toBeUndefined();
  const observer = seriesSnapshot(4, true);
  observer.view.result!.participant = false;
  await deliver(observer);
  expect(mvp()).toBeUndefined();
  await deliver(seriesSnapshot(5, true));
  expect(mvp()).toContain("白1");
  const guest = seriesSnapshot(6, true);
  delete guest.view.series!.me;
  await deliver(guest);
  await deliver(seriesSnapshot(5, true));
  expect(mvp()).toBeUndefined();
  expect(find(".series-board")).toBeNull();
  expect(host.textContent).not.toContain("白1");
});

it("keeps the live countdown and does not exchange progress packets during a six-person match", async () => {
  vi.mocked(api.temporary).mockResolvedValueOnce({ ticket: "initial" });
  const session = new LiveSession(slug, true);
  const unmount = session.mount();
  try {
    await vi.advanceTimersByTimeAsync(0);
    const socket = Socket.current;
    socket.onopen?.();
    socket.deliver({ type: "pack", id: info.id, version: 1, words: [{ id: "one", display: "a", reading: "a" }] });
    socket.deliver({ type: "state", ...snapshot({ ...lobby(true), ready: false }) });
    for (let i = 0; i < 3; i++) socket.deliver({ type: "pong", sent: performance.now(), now: Date.now() });
    await vi.dynamicImportSettled();
    expect(socket.packets.some(p => p.type === "ready")).toBe(true);
    socket.deliver({ type: "order", id: info.id, version: 2, order: [0] });
    const game = { ...match(), total: 0 };
    socket.deliver({ type: "state", ...snapshot(game, false, 2) });
    expect(session.snapshot().run?.id).toBe(info.id);
    expect(session.snapshot().run?.prompt).toBe(ExchangePrompt);
    await vi.advanceTimersByTimeAsync(3999);
    expect(session.snapshot().exchangeNotice).toBeUndefined();
    await vi.advanceTimersByTimeAsync(3501);
    expect(session.snapshot().exchangeNotice).toEqual(game.exchange!.notice);
    expect(socket.packets.some(p => p.type === "progress")).toBe(false);
    socket.deliver({ type: "total", id: info.id, total: 1234, at: Date.now() });
    expect(session.snapshot().view?.round).not.toMatchObject({ total: 1234 });
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(session.snapshot().exchangeNotice).toBeUndefined();
  } finally {
    unmount();
  }
});

it("keeps the director's board free of totals and opponents throughout play", async () => {
  await visit(snapshot({ ...match(false), total: 12345 }, true));
  expect(host.textContent).not.toContain("対戦中");
  await act(async () => { await vi.advanceTimersByTimeAsync(4500); });
  expect(find(".live-watch").textContent).toContain("交流戦・対戦中");
  expect(host.textContent).not.toMatch(/12,345|速報|名簿を確認|対戦表/);
});

it.each(["director", "player", "visitor"])("does not show interim counts to the %s during collection", async who => {
  const game = match(who === "player");
  game.startsAt = Date.now() - 60100;
  game.endsAt = Date.now() - 100;
  game.canPlay = false;
  game.exchange = { ...sixConfig, collecting: true };
  await visit(snapshot(game, who === "director"));
  const check = () => {
    if (who === "visitor") expect(find(".live-watch")).toBeNull();
    else expect(find(".live-watch").textContent).toContain("集計中");
    expect(host.textContent).not.toContain("人／");
    expect(find("#live-results")).toBeNull();
  };
  check();
  await deliver(snapshot({ ...game, received: 5 }, who === "director", 2));
  check();
});

it("clears results and open history if a director without a seat loses the role", async () => {
  const result = { ...standings("wins"), participant: false, receipt: undefined };
  await visit(snapshot(null, true, 2, result));
  vi.mocked(api.temporary).mockResolvedValueOnce({ results: [result] });
  await click("このルームの履歴");
  expect(find("#live-results")).not.toBeNull();
  expect(find('[aria-label="交流戦の履歴"]')).not.toBeNull();
  await deliver(snapshot(null, false, 3));
  expect(find("#live-results")).toBeNull();
  expect(find('[aria-label="交流戦の履歴"]')).toBeNull();
  expect(host.textContent).not.toMatch(/青の勝ち|対戦表|青1|白1/);
});

it.each(["wins", "total"] as const)("shows the published %s score in results and history beyond ten minutes", async mode => {
  const result = standings(mode, Date.now() - 601000);
  await visit(snapshot(null, false, 2, result));
  const summary = find('section[aria-labelledby=live-results]');
  expect(find("#live-results").textContent).toBe("交流戦の結果");
  expect(summary.textContent).toContain(mode === "wins" ? "青の勝ち青2勝白1勝" : "白の勝ち青2,200点白2,600点");
  expect(summary.querySelector('[aria-live=polite]')).not.toBeNull();
  expect(summary.querySelector('[role=status]:empty')).toBeNull();
  expect(summary.textContent!.includes("対戦表")).toBe(mode === "wins");
  expect(summary.querySelectorAll(".live-ranking tbody tr")).toHaveLength(6);
  const winner = mode === "wins" ? "blue" : "white";
  expect(summary.querySelector(".exchange-verdict")?.getAttribute("data-exchange-team")).toBe(winner);
  expect(summary.querySelectorAll(".exchange-score svg")).toHaveLength(1);
  expect(summary.querySelector(".exchange-score [data-winner=true]")?.getAttribute("data-exchange-team")).toBe(winner);
  expect(button("次も参加する")).toBeUndefined();
  vi.mocked(api.temporary).mockResolvedValueOnce({ results: [result] });
  await click("このルームの履歴");
  const history = find('[aria-label="交流戦の履歴"]');
  expect(history.textContent).toContain(mode === "wins" ? "青の勝ち" : "白の勝ち");
  expect(history.querySelector("button .exchange-verdict")?.getAttribute("data-exchange-team")).toBe(winner);
  await act(async () => history.querySelectorAll("button")[1].click());
  expect(history.textContent).toContain("交流戦の結果");
  expect(history.querySelector(".exchange-score [data-winner=true]")?.getAttribute("data-exchange-team")).toBe(winner);
  if (mode === "wins") {
    expect(matchupRows(history)).toEqual(matchupRows(summary));
  } else {
    expect(host.querySelector(".exchange-matchups")).toBeNull();
  }
  expect(history.querySelector('[aria-live=polite]')).toBeNull();
  await act(async () => Socket.current.deliver({ type: "deleted" }));
  expect(host.textContent).not.toMatch(/白の勝ち|青の勝ち|青1|白1/);
});

it("keeps team colours attached to membership, even with misleading nicknames and reordered ranks", async () => {
  const result = standings("wins");
  const exchange = result.exchange!;
  const names = new Map([["青1", "白っぽい人"], ["白1", "青い空"]]);
  for (const row of [...result.rows, ...exchange.players]) row.name = names.get(row.name) ?? row.name;
  Object.assign(exchange.pairs![0], { blue: "白っぽい人", white: "青い空" });
  result.rows.reverse();
  await visit(snapshot(null, false, 2, result));
  expect(matchupRows(host)).toEqual([
    ["白っぽい人（900点）", "勝ち", "青い空（850点）"],
    ["青2（800点）", "勝ち", "白2（750点）"],
    ["青3（500点）", "勝ち", "白3（1,000点）"],
  ]);
  const table = find(".exchange-matchups");
  expect(Array.from(table.querySelectorAll("tbody .exchange-verdict"), el => el.getAttribute("data-exchange-team")))
    .toEqual(["blue", "blue", "white"]);
  expect(Array.from(table.querySelectorAll("td[aria-label]"), el => el.getAttribute("aria-label")))
    .toEqual(["青の勝ち", "青の勝ち", "白の勝ち"]);
  expect(table.querySelectorAll('[data-exchange-team="blue"] .lucide-arrow-left')).toHaveLength(2);
  expect(table.querySelectorAll('[data-exchange-team="white"] .lucide-arrow-right')).toHaveLength(1);
  expect(Array.from(table.querySelectorAll("[data-winner=true] bdi"), el => el.textContent))
    .toEqual(["白っぽい人", "青2", "白3"]);
  for (const row of host.querySelectorAll(".live-ranking tbody tr")) {
    const name = row.querySelector("bdi")!.textContent;
    expect(row.querySelector(".exchange-team")?.getAttribute("data-exchange-team"))
      .toBe(exchange.players.find(player => player.name === name)!.team);
  }
});

it("does not display an unpublished result or disclose individual marks to a visitor", async () => {
  await visit(snapshot(null, false, 2, standings("wins", Date.now() + 1)));
  expect(find("#live-results")).toBeNull();
  await deliver(snapshot(null, false, 3, { ...standings("wins"), participant: false }));
  expect(host.textContent).not.toMatch(/勝ち|対戦表|青1|白1/);
  expect(button("このルームの履歴")).toBeUndefined();
});

it("binds each cup comparison to its own authorized result and removes an open sheet on a role change", async () => {
  const names = ["甲", "乙", "丙", "丁"];
  const first: LiveResult = { ...info, count: 4, total: 120, participant: false, revealedAt: Date.now() - 70000,
    rows: names.map((name, i) => ({ name, score: 900 - i, rank: i + 1, me: false, accuracy: 100, correctKeys: 50 })) };
  const second: LiveResult = { ...first, id: "second", number: 2, revealedAt: Date.now(),
    rows: first.rows.map((row, i) => ({ ...row, score: 800 - i })) };
  const state = snapshot(null, true, 1, second);
  state.view.cup = { size: 4, signupMinutes: 10, replySeconds: 60,
    rounds: [{ number: 1, slots: names, outcomes: ["left", "left"] },
      { number: 2, slots: ["甲", "丙", "乙", "丁"], outcomes: ["left", "left"] }],
    ranks: [["甲"], ["丙"], ["乙"], ["丁"]] };
  await visit(state);
  expect(find('[data-cup-score="2"] .cup-scores li').textContent).toBe("第1組2点差甲800点丙798点");
  expect(find(".cup-board").textContent).not.toMatch(/800|798|点差/);
  vi.mocked(api.temporary).mockResolvedValueOnce({ results: [second, first] });
  await click("各回の個人得点表");
  const panel = find('[aria-label="打鍵杯の履歴"]');
  const buttons = panel.querySelectorAll<HTMLButtonElement>("button[aria-expanded=false]");
  await act(async () => buttons[1].click());
  expect(panel.querySelector(".cup-scores li")?.textContent).toBe("第1組1点差甲900点乙899点");
  await act(async () => buttons[0].click());
  expect(panel.textContent).not.toContain("900点");
  expect(panel.querySelector(".cup-scores li")?.textContent).toBe("第1組2点差甲800点丙798点");
  state.view = { ...state.view, owner: false, version: 2, cup: { ...state.view.cup, me: "甲" } };
  await deliver(state);
  expect(find(".cup-draw")).not.toBeNull();
  expect(find("[data-cup-score], .cup-scores, .live-ranking")).toBeNull();
  expect(host.textContent).not.toMatch(/800|798|900|点差/);
  await act(async () => Socket.current.onclose?.({ code: 1006 }));
  expect(find(".cup-board, .cup-scores")).toBeNull();
});

it("never joins a personal sheet to the pending cup draw or a future announcement", async () => {
  const slots = ["甲", "乙", "丙", "丁"];
  const result: LiveResult = { ...info, count: 4, total: 10, participant: true, revealedAt: Date.now(),
    rows: slots.map((name, i) => ({ name, score: 3210 - i, rank: i + 1, me: !i, accuracy: 100, correctKeys: 10 })) };
  const state = snapshot(null, false, 1, result);
  state.view.cup = { size: 4, signupMinutes: 10, replySeconds: 60, me: "甲", rounds: [], current: { number: 1, slots } };
  await visit(state);
  expect(find(".cup-draw")).not.toBeNull();
  expect(host.textContent).not.toMatch(/3,?210|点差/);
  expect(find("[data-cup-score]")).toBeNull();
  state.view.cup.rounds = [{ number: 1, slots, outcomes: ["left", "left"] }];
  delete state.view.cup.current;
  state.view.version++;
  result.revealedAt++;
  await deliver(state);
  expect(find("[data-cup-score]")).toBeNull();
  state.view.version++;
  result.revealedAt--;
  await deliver(state);
  expect(find(".cup-scores").textContent).toContain("3,210点");
});

it("highlights the player's pair even without an individual ranking row", async () => {
  const result = standings("wins");
  result.rows = result.rows.filter(row => !row.me);
  result.receipt = "withdrawn";
  const exchange = result.exchange!;
  exchange.unrankedName = "青1";
  exchange.players[0] = { team: "blue", name: "青1", status: "withdrawn" };
  exchange.pairs![0].outcome = "white";
  exchange.outcome = "white";
  exchange.values = { blue: 1, white: 2 };
  await visit(snapshot(null, false, 2, result));
  const summary = find('section[aria-labelledby=live-results]');
  expect(summary.querySelector(".exchange-matchups tr.bg-pine-tint")?.textContent).toContain("青1（記録なし）");
  expect(summary.querySelector("ul")?.textContent).toContain("青1（棄権）自分");
  expect(summary.querySelector("ul .exchange-team")?.getAttribute("data-exchange-team")).toBe("blue");
});

it("distinguishes a valid zero from a missing score, a drawn pair from a void pair, and a void match", async () => {
  const result = standings("wins");
  const exchange = result.exchange!;
  exchange.values = { blue: 0, white: 0 };
  exchange.outcome = "draw";
  exchange.pairs!.forEach((pair, i) => { pair.outcome = i ? "void" : "draw"; });
  exchange.players = [
    { name: "青1", team: "blue", status: "accepted", score: 0 },
    { name: "白1", team: "white", status: "accepted", score: 0 },
    { name: "青2", team: "blue", status: "withdrawn" },
    { name: "白2", team: "white", status: "empty" },
    { name: "青3", team: "blue", status: "missing" },
    { name: "白3", team: "white", status: "missing" },
  ];
  result.rows = result.rows.filter(row => row.name.endsWith("1")).map(row => ({ ...row, score: 0 }));
  await visit(snapshot(null, false, 2, result));
  expect(host.textContent).toContain("引き分け青0勝白0勝");
  expect(find(".exchange-matchups svg")).toBeNull();
  expect(find(".exchange-verdict[data-exchange-team], .exchange-score svg, [data-winner=true]")).toBeNull();
  expect(matchupRows(host)).toEqual([
    ["青1（0点）", "引き分け", "白1（0点）"],
    ["青2（記録なし）", "不成立", "白2（記録なし）"],
    ["青3（記録なし）", "不成立", "白3（記録なし）"],
  ]);
  expect(host.textContent).toMatch(/青2（棄権）.*白2（正打なし）.*青3（未提出）/);
  exchange.mode = "total";
  exchange.pairs = undefined;
  exchange.outcome = "blue";
  exchange.players[1] = { name: "白1", team: "white", status: "missing" };
  await deliver(snapshot(null, false, 3, { ...result, rows: result.rows.slice(0, 1) }));
  expect(host.textContent).toContain("青の勝ち青0点白記録なし");
  expect(find(".exchange-score [data-winner=true]")?.getAttribute("data-exchange-team")).toBe("blue");
  exchange.outcome = "void";
  exchange.players = exchange.players.map(p => ({ ...p, status: "missing" }));
  await deliver(snapshot(null, false, 4, { ...result, receipt: undefined, rows: [] }));
  expect(host.textContent).toContain("不成立青記録なし白記録なし");
  expect(find(".exchange-verdict[data-exchange-team], .exchange-score svg, [data-winner=true]")).toBeNull();
  expect(find(".live-ranking")).toBeNull();
});
