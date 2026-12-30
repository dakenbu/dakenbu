import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { compileCheers } from "../src/shared/training-cheers.ts";
import { generateCheers } from "./generate-cheers.mjs";

const lines = compileCheers(readFileSync(join(import.meta.dirname, "../data/training-cheers.csv"), "utf8"));
const args = ["--voice", "voice123", "--speaker", "aoi", "--name", "あおい"];
const mp3 = Buffer.from([0xff, 0xfb, 0x90, 0x64, ...new Array(413).fill(0)]);
let directory, folder, request;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "cheers-"));
  folder = join(directory, "aoi");
  request = vi.fn(async () => new Response(mp3));
  vi.stubGlobal("fetch", request);
  vi.stubEnv("FISH_API_KEY", "test-key");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

it("generates the entire script once and resumes without duplicate calls", async () => {
  await generateCheers(args, directory);
  await generateCheers(args, directory);
  expect(request).toHaveBeenCalledTimes(lines.length);
  expect(readFileSync(join(folder, "name.txt"), "utf8")).toBe("あおい\n");
  expect(readdirSync(folder)).toHaveLength(lines.length + 1);
  for (const [i, { id, text }] of lines.entries()) {
    const [url, init] = request.mock.calls[i];
    expect(url).toBe("https://api.fish.audio/v1/tts");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ Authorization: "Bearer test-key", model: "s3-pro-free", "Content-Type": "application/json" });
    expect(JSON.parse(init.body)).toEqual({ text, reference_id: "voice123", format: "mp3" });
    expect(readFileSync(join(folder, id + ".mp3"))).toEqual(mp3);
  }
});

it("previews without a key or side effects, and requires a key for generation", async () => {
  vi.stubEnv("FISH_API_KEY", undefined);
  await generateCheers([...args, "--dry-run"], directory);
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining(`生成予定 ${lines.length}件`));
  await expect(generateCheers(args, directory)).rejects.toThrow("FISH_API_KEY");
  expect(request).not.toHaveBeenCalled();
  expect(readdirSync(directory)).toEqual([]);
});

it("creates the missing audio directory only after the first successful sample", async () => {
  const root = join(directory, "cheers");
  const sample = [...args, "--only", "done-5", "--model", "s3-pro-free"];
  await generateCheers([...sample, "--dry-run"], root);
  expect(request).not.toHaveBeenCalled();
  expect(readdirSync(directory)).toEqual([]);
  request.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(generateCheers(sample, root)).rejects.toThrow("403");
  expect(readdirSync(directory)).toEqual([]);
  await generateCheers(sample, root);
  expect(request.mock.calls.map(([, init]) => init.headers.model)).toEqual(["s3-pro-free", "s3-pro-free"]);
  expect(readFileSync(join(root, "aoi/done-5.mp3"))).toEqual(mp3);
  expect(readFileSync(join(root, "aoi/name.txt"), "utf8")).toBe("あおい\n");
});

it("generates a single sample with the explicitly selected model, respecting rate limits", async () => {
  request.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "0.001" } }));
  await generateCheers(["--voice", "abc123", "--model", "s3-pro", "--only", "good-0"], directory);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][1].headers.model).toBe("s3-pro");
  expect(readdirSync(join(directory, "abc123")).sort()).toEqual(["good-0.mp3", "name.txt"]);
});

it("keeps partial results on API failure and skips WAV even with --force", async () => {
  mkdirSync(folder);
  writeFileSync(join(folder, "good-0.wav"), "original");
  request.mockResolvedValueOnce(new Response(mp3)).mockResolvedValueOnce(new Response("private", { status: 401 }));
  await expect(generateCheers([...args, "--force"], directory)).rejects.toThrow(/good-2.*401/);
  expect(request).toHaveBeenCalledTimes(2);
  expect(readdirSync(folder).sort()).toEqual(["good-0.wav", "good-1.mp3", "name.txt"]);
  request.mockClear();
  await generateCheers(args, directory);
  // The WAV and the first successful MP3 are both skipped on resume.
  expect(request).toHaveBeenCalledTimes(lines.length - 2);
  expect(JSON.parse(request.mock.calls[0][1].body).text).toBe(lines[2].text);
});

it("rejects invalid responses before replacing an existing recording", async () => {
  mkdirSync(folder);
  const path = join(folder, "good-0.mp3");
  writeFileSync(path, "original");
  request.mockResolvedValueOnce(Response.json({ error: "not audio" }));
  const replace = [...args, "--only", "good-0", "--force"];
  await expect(generateCheers(replace, directory)).rejects.toThrow("MP3");
  expect(readFileSync(path, "utf8")).toBe("original");
  const tag = Buffer.from([73, 68, 51, 4, 0, 0, 0, 0, 0, 1, 0]);
  request.mockResolvedValueOnce(new Response(tag));
  await expect(generateCheers(replace, directory)).rejects.toThrow("MP3");
  expect(readFileSync(path, "utf8")).toBe("original");
  const tagged = Buffer.concat([tag, mp3]);
  request.mockResolvedValueOnce(new Response(tagged));
  await generateCheers(replace, directory);
  expect(readFileSync(path)).toEqual(tagged);
});

it("rejects invalid paths, unknown models and unknown lines before calling Fish Audio", async () => {
  for (const flags of [["--speaker", "../escape"], ["--only", "bad"], ["--model", "typo"], ["--name", " "]]) {
    await expect(generateCheers(["--voice", "abc", ...flags], directory)).rejects.toThrow();
  }
  expect(request).not.toHaveBeenCalled();
  expect(readdirSync(directory)).toEqual([]);
});
