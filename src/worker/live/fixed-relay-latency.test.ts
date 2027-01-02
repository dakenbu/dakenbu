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

it("reserves echoes in receipt order across new probes and independent authorization", () => {
  const latency = new FixedRelayLatency();
  for (const ms of [10, 40]) latency.echo(latency.probe(0), ms);
  const id = latency.probe(100);
  const third = latency.reserve(id, 150)!;
  expect(latency.reserve(id, 160)).toBeUndefined();
  const fourth = latency.reserve(latency.probe(170), 260)!;
  expect(latency.limitMs).toBe(0);
  third(true);
  third(true);
  expect(latency.limitMs).toBe(40);
  fourth(false);
  expect(latency.limitMs).toBe(40);
});
