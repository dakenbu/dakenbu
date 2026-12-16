import { afterEach, describe, expect, it, vi } from "vitest";
import { beginVisit, deviceGroup, sourceGroup } from "./traffic";

const origin = "https://dakenbu.example";
function setup() {
  const id = crypto.randomUUID();
  const calls: RequestInit[] = [];
  const mock = vi.fn(async (_url: string, init: RequestInit) => {
    calls.push(init);
    return calls.length === 1 ? Response.json({ id }, { status: 201 }) : new Response(null, { status: 204 });
  });
  vi.stubGlobal("fetch", mock);
  vi.stubGlobal("window", { location: { origin } });
  vi.stubGlobal("document", { referrer: "https://t.co/private-invite?key=not-for-analytics" });
  vi.stubGlobal("navigator", { userAgent: "Mobile", maxTouchPoints: 3 });
  return { mock, calls, id };
}

afterEach(() => vi.unstubAllGlobals());

describe("home page measurement", () => {
  it("sends only a single well-formed campaign code, independent of the referrer", () => {
    const { calls } = setup();
    const code = "Aa-_123456789012";
    vi.stubGlobal("document", { referrer: "" });
    for (const search of ["?via=" + code + "&key=ignored", "?via=ignored", "?via=" + code + "&via=" + code]) {
      vi.stubGlobal("window", { location: { origin, search } });
      beginVisit("quantum");
    }
    const events = calls.map(call => JSON.parse(String(call.body)));
    expect(events.map(e => e.campaign)).toEqual([code, undefined, undefined]);
    expect(events[0].source).toBe("direct");
    expect(JSON.stringify(events)).not.toContain("ignored");
  });

  it("only sends the allowlisted groups and the first start and finish per page", async () => {
    const { calls, id } = setup();
    const mark = beginVisit();
    for (const action of ["start", "start", "finish", "start", "finish"] as const) mark(action);
    await vi.waitFor(() => expect(calls.length).toBe(3));
    expect(calls.map(c => JSON.parse(String(c.body)))).toEqual([
      { event: "view", source: "x", device: "mobile" }, { event: "start", id }, { event: "finish", id },
    ]);
    expect(JSON.stringify(calls)).not.toContain("private-invite");
    expect(calls.every(c => c.referrerPolicy === "origin")).toBe(true);
    expect(calls.every(c => c.credentials === "omit")).toBe(true);
  });

  it.each(["quantum", "physics"] as const)("counts %s independently of ranking submission", async page => {
    const { id, calls } = setup();
    const mark = beginVisit(page);
    mark("start");
    mark("finish");
    mark("start");
    mark("finish");
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    expect(calls.map(call => JSON.parse(String(call.body)))).toEqual([
      { event: "view", page, device: "mobile", source: "x" },
      { event: "start", id }, { event: "finish", id },
    ]);
  });

  it("does not block play or retry when measurement is unavailable", async () => {
    const { mock } = setup();
    mock.mockRejectedValueOnce(new Error("offline"));
    const mark = beginVisit();
    mark("start");
    mark("finish");
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("does not post opted-out visits", () => {
    const { mock } = setup();
    for (const settings of [{ doNotTrack: "1" }, { globalPrivacyControl: true }]) {
      vi.stubGlobal("navigator", settings);
      beginVisit()("start");
    }
    expect(mock).not.toHaveBeenCalled();
  });

  it("reduces referrers and user agents to broad categories", () => {
    expect(sourceGroup("", origin)).toBe("direct");
    expect(sourceGroup(origin + "/dashboard", origin)).toBe("internal");
    expect(sourceGroup("https://www.google.co.jp/search?q=words", origin)).toBe("search");
    expect(sourceGroup("https://accounts.google.com/", origin)).toBe("other");
    expect(sourceGroup("https://app.slack.com/channel", origin)).toBe("chat");
    expect(sourceGroup("https://t.co.invalid.example/a", origin)).toBe("other");
    expect(sourceGroup("not a URL", origin)).toBe("other");
    expect(deviceGroup("Macintosh", 0)).toBe("desktop");
    expect(deviceGroup("Macintosh", 5)).toBe("mobile");
    expect(deviceGroup("Android", 0)).toBe("mobile");
  });
});
