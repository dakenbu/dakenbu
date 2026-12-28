import { hash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { build } from "vite";
import { compileCheers } from "../src/shared/training-cheers.ts";
import { buildCheerFixtures } from "./cheer-fixtures.mjs";

vi.mock("vite", async original => ({ ...await original(), build: vi.fn() }));

it("bundles node_modules like any other speaker and excludes hidden files and folders", { timeout: 30_000 }, async ({ onTestFinished }) => {
  build.mockImplementationOnce((await vi.importActual("vite")).build);
  const hidden = "hidden-cheer-fixture";
  const fixtures = await buildCheerFixtures(undefined, {
    prepareAudio(audio) {
      renameSync(join(audio, "test-0"), join(audio, "another"));
      renameSync(join(audio, "test-1"), join(audio, "node_modules"));
      for (const dir of [".git", ".hidden"]) {
        mkdirSync(join(audio, dir));
        for (const file of ["name.txt", "description.txt", "good-0.wav"]) writeFileSync(join(audio, dir, file), hidden);
      }
      writeFileSync(join(audio, "node_modules/._done-5.mp3"), hidden);
    },
  });
  onTestFinished(fixtures.dispose);
  const assets = join(fixtures.assets, "assets");
  const output = readdirSync(assets).map(file => readFileSync(join(assets, file)));
  for (const speaker of ["another", "node_modules"]) {
    for (const file of readdirSync(join(fixtures.audio, speaker))) {
      if (file.startsWith(".")) continue;
      const path = `/src/client/audio/cheers/${speaker}/${file}`;
      const source = readFileSync(join(fixtures.audio, speaker, file));
      expect(output.some(bytes => bytes.includes(path)), path).toBe(true);
      expect(output.some(bytes => file.endsWith(".wav") ? bytes.equals(source) : bytes.includes(source)), path).toBe(true);
    }
  }
  expect(output.some(bytes => bytes.includes(hidden))).toBe(false);
});

it("keeps a linked audio directory intact on build failure and retry", async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "cheer-source-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const client = join(dir, "client");
  const local = join(dir, "audio/cheers");
  mkdirSync(client);
  mkdirSync(join(local, "test-2"), { recursive: true });
  symlinkSync(join(dir, "audio"), join(client, "audio"), "dir");
  writeFileSync(join(local, "test-2/good-0.wav"), "original");
  writeFileSync(join(local, "local.txt"), "local");

  build.mockRejectedValueOnce(new Error("build failed"));
  await expect(buildCheerFixtures(client)).rejects.toThrow("build failed");
  expect(existsSync(build.mock.calls.at(-1)[0].root)).toBe(false);
  const fixtures = await buildCheerFixtures(client);
  try {
    expect(readdirSync(fixtures.audio)).toHaveLength(6);
    for (const folder of readdirSync(fixtures.audio)) {
      expect(readdirSync(join(fixtures.audio, folder)).filter(file => file.endsWith(".wav")).sort())
        .toEqual(["done-5.wav", "good-0.wav", "heckle-0.wav"]);
    }
    expect(existsSync(join(fixtures.audio, "local.txt"))).toBe(false);
    expect(readFileSync(join(fixtures.audio, "test-2/good-0.wav")).toString("ascii", 8, 12)).toBe("WAVE");
  } finally {
    fixtures.dispose();
  }
  expect(existsSync(fixtures.audio)).toBe(false);
  expect(readdirSync(local).sort()).toEqual(["local.txt", "test-2"]);
  expect(readFileSync(join(local, "test-2/good-0.wav"), "utf8")).toBe("original");
});

it("gives only the requested speaker a distinct WAV for every line in the script", async ({ onTestFinished }) => {
  const fixtures = await buildCheerFixtures(undefined, { fullSpeaker: "女性A" });
  onTestFinished(fixtures.dispose);
  const speakers = readdirSync(fixtures.audio);
  expect(speakers).toHaveLength(1);
  const folder = join(fixtures.audio, speakers[0]);
  expect(readFileSync(join(folder, "name.txt"), "utf8")).toBe("女性A");
  const ids = compileCheers(readFileSync("data/training-cheers.csv", "utf8")).map(line => line.id);
  const files = readdirSync(folder).filter(file => file.endsWith(".wav"));
  expect(files.sort()).toEqual(ids.map(id => id + ".wav").sort());
  expect(new Set(files.map(file => hash("sha256", readFileSync(join(folder, file))))).size).toBe(ids.length);
  const time = readFileSync(join(folder, "time-30.wav"));
  expect(time.readUInt32LE(40) / time.readUInt32LE(28)).toBeGreaterThanOrEqual(1); // data size / byte rate
});
