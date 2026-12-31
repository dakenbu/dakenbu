import { afterEach, expect, it, vi } from "vitest";
import type { MatchView, RequestBody } from "../../shared/karuta";
import { connect, type Status } from "./karuta-session";

const view: MatchView = { phase: "playing", prompt: "あ", scores: [0, 0], results: [], seat: 1, seconds: 60 };
const ticket = { code: "test", issued: 1, signature: "test" };
const lost = () => Promise.reject(new TypeError());
const ok = (data: unknown) => async () => Response.json(data);
const tick = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);
function pending() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}
function setup() {
  vi.useFakeTimers();
  const requests: RequestBody[] = [];
  const respond = vi.fn<() => Promise<Response>>().mockImplementation(ok(view));
  vi.stubGlobal("fetch", (_url: string, options: RequestInit) => {
    requests.push(JSON.parse(String(options.body)));
    return respond();
  });
  const states: Status[] = [];
  return { respond, requests, states, update: (s: Status) => states.push(s) };
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it("reissues only before a ticket arrives and retries the same creation", async () => {
  const { respond, update, requests } = setup();
  respond.mockImplementationOnce(lost).mockImplementationOnce(ok(ticket)).mockImplementationOnce(lost);
  const session = connect(undefined, update);
  await tick(3000);
  expect(requests.map(r => r.op)).toEqual(["issue", "issue", "create", "create", "sync"]);
  expect(new Set(requests.map(r => r.key)).size).toBe(1);
  expect(JSON.stringify(requests[2]) === JSON.stringify(requests[3])).toBe(true);
  expect("signature" in requests[4]).toBe(false);
  session.stop();
});

it("recovers the same guest and synchronizes before another confirmation", async () => {
  const { respond, update, requests } = setup();
  respond.mockImplementationOnce(lost);
  const session = connect("test", update);
  await tick();
  respond.mockImplementationOnce(lost);
  session.answer(1, "x");
  await tick(1);
  session.answer(1, "x");
  await tick();
  respond.mockImplementationOnce(ok({ ...view, phase: "finished" }));
  session.answer(1, "y");
  await tick(5000);
  expect(requests.map(r => r.op)).toEqual(["join", "join", "answer", "sync", "answer"]);
  expect(new Set(requests.map(r => r.key)).size).toBe(1);
});

it("aborts stalled requests after five seconds", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn((_url: string, options: RequestInit) => new Promise<Response>((_, reject) => {
    options.signal!.addEventListener("abort", () => reject(new Error()));
  }));
  vi.stubGlobal("fetch", fetch);
  const update = vi.fn();
  const session = connect("test", update);
  await tick(4999);
  expect(update).not.toHaveBeenCalled();
  await tick(1001);
  expect(fetch).toHaveBeenCalledTimes(2);
  session.stop();
});

it("ignores superseded polls and responses after close", async () => {
  const { respond, update, states } = setup();
  const session = connect("test", update);
  await tick(0);
  const poll = pending();
  respond.mockReturnValueOnce(poll.promise).mockImplementationOnce(ok({ ...view, phase: "interval" }));
  await tick();
  session.answer(1, "x");
  await tick(0);
  poll.resolve(Response.json(view));
  await tick(0);
  expect(states.at(-1)?.view?.phase).toBe("interval");
  const previous = states.length;
  const late = pending();
  respond.mockReturnValueOnce(late.promise);
  await tick();
  session.stop();
  late.resolve(Response.json(view));
  await tick(3000);
  expect(states.length).toBe(previous);
});

it("can resume before a pending one-second retry crosses the result cutoff", async () => {
  const { respond, update, states, requests } = setup();
  vi.setSystemTime(3_598_200);
  const session = connect("test", update);
  await tick(0);
  respond.mockImplementationOnce(lost);
  await tick();
  expect(states.at(-1)?.busy).toBe(true);
  await tick(200);
  respond.mockImplementationOnce(async () => Date.now() < 3_600_000
    ? Response.json({ ...view, phase: "finished" }) : new Response("{}", { status: 403 }));
  session.reconnect();
  session.reconnect();
  await tick(0);
  expect(states.at(-1)?.view?.phase).toBe("finished");
  session.reconnect();
  await tick(1000);
  expect(requests.map(r => r.op)).toEqual(["join", "sync", "sync"]);
});

it("an immediate retry resumes the same operation once and synchronizes a lost answer", async () => {
  const { respond, update, requests } = setup();
  const pendingIssue = pending();
  respond.mockImplementationOnce(lost).mockReturnValueOnce(pendingIssue.promise);
  const session = connect(undefined, update);
  await tick(0);
  session.reconnect();
  session.reconnect();
  await tick();
  expect(requests.map(r => r.op)).toEqual(["issue", "issue"]);
  pendingIssue.resolve(Response.json(ticket));
  await tick(0);
  respond.mockImplementationOnce(lost);
  session.answer(1, "test");
  await tick(0);
  session.reconnect();
  session.reconnect();
  await tick(0);
  session.stop();
  session.reconnect();
  await tick(2000);
  expect(requests.map(r => r.op)).toEqual(["issue", "issue", "create", "answer", "sync"]);
  expect(new Set(requests.map(r => r.key)).size).toBe(1);
});
