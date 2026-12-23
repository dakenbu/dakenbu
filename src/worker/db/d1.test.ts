import { expect, it } from "vitest";
import { createTestD1 } from "./d1.test-helper";

it("runs statements in order and rolls back earlier writes when a D1 batch fails", async () => {
  const { d1, sqlite } = createTestD1();
  try {
    const insert = d1.prepare("INSERT INTO visit_campaigns VALUES (?, 'example', 0, 1)");
    const read = d1.prepare("SELECT code FROM visit_campaigns");
    const code = "abcdefghijklmnop";
    await expect(d1.batch([insert.bind(code), insert.bind(code)])).rejects.toThrow(/UNIQUE/);
    expect(await read.first()).toBeNull();
    expect(await read.raw({ columnNames: true })).toEqual([["code"]]);
    const remove = d1.prepare("DELETE FROM visit_campaigns WHERE code = ? RETURNING code").bind(code);
    const results = await d1.batch([insert.bind(code), read, remove, remove]);
    expect(results.map(r => r.meta.changes)).toEqual([1, 0, 1, 0]);
    expect(results.map(r => r.results)).toEqual([[], [{ code }], [{ code }], []]);
    expect(await read.first("code")).toBeNull();
  } finally {
    sqlite.close();
  }
});

it("keeps duplicate column names and values in raw rows", async () => {
  const { d1, sqlite } = createTestD1();
  try {
    const read = d1.prepare("SELECT 1 AS value, 2 AS value");
    expect(await read.raw()).toEqual([[1, 2]]);
    expect(await read.raw({ columnNames: true })).toEqual([["value", "value"], [1, 2]]);
    // Local D1 returns an empty header row when the statement has no result columns.
    const noColumns = d1.prepare("DELETE FROM visit_campaigns WHERE 0");
    expect(await noColumns.raw({ columnNames: true })).toEqual([[]]);
  } finally {
    sqlite.close();
  }
});

it("includes RETURNING rows and cascaded changes in run without carrying counts into reads", async () => {
  const { d1, sqlite } = createTestD1();
  try {
    sqlite.exec(`
      INSERT INTO word_packs (id, title, created_at) VALUES ('p', 'Example', 0);
      INSERT INTO words (id, pack_id, display, reading) VALUES ('w', 'p', 'A', 'a');
    `);
    const deleted = await d1.prepare("DELETE FROM word_packs WHERE id = ? RETURNING id").bind("p").run();
    expect(deleted).toMatchObject({ results: [{ id: "p" }], meta: { changes: 2 } });
    const read = d1.prepare("SELECT COUNT(*) AS n FROM words");
    expect(await read.run()).toMatchObject({ results: [{ n: 0 }], meta: { changes: 0 } });
    expect(await read.first("n")).toBe(0);
  } finally {
    sqlite.close();
  }
});
