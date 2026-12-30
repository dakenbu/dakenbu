import { expect, it } from "vitest";
import { FixedRelayLatency } from "./fixed-relay-latency";

it("uses the median of the latest five room-measured round trips after three replies", () => {
  const latency = new FixedRelayLatency();
  let now = 0;
  const add = (ms: number) => {
    const id = latency.probe(now);
    now += ms;
    latency.echo(id, now);
    return latency.limitMs;
  };
  expect([38, 40, 210, 43, 39].map(add)).toEqual([0, 0, 40, 41, 40]);
  expect([50, 120, 200, 200, 200].map(add)).toEqual([43, 50, 50, 100, 100]);
});

it("ignores crossed, repeated, negative and superseded measurements", () => {
  const a = new FixedRelayLatency(), b = new FixedRelayLatency();
  const stale = a.probe(100);
  const current = a.probe(200);
  a.echo(stale, 212);
  b.echo(current, 220);
  a.echo(current, 230);
  a.echo(current, 280);
  const backward = a.probe(300);
  a.echo(backward, 299);
  a.echo(backward, 310);
  for (const sampler of [a, b]) {
    sampler.echo(sampler.probe(400), 420);
    expect(sampler.limitMs).toBe(0);
    sampler.echo(sampler.probe(500), 540);
  }
  expect(a.limitMs).toBe(30);
  expect(b.limitMs).toBe(0);
});
