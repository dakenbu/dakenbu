import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createTestD1 } from "../db/d1.test-helper";

it("migrates historical records in place", () => {
  const db = createTestD1();
  const now = Date.now();
  db.sqlite.exec("DROP TABLE open_scores; DROP TABLE open_play_sessions; DROP TABLE open_players;");
  db.sqlite.exec(readFileSync("drizzle/0005_open_rankings.sql", "utf8"));
  db.sqlite.exec(`INSERT INTO open_players VALUES ('old','old-player','以前',1,2);
    INSERT INTO open_scores VALUES ('win','quantum','old',100,0.17,100,10,0,1,'2026-W51',50);
    INSERT INTO open_play_sessions VALUES ('running','quantum',${now},${now + 360000},0);`);
  const row = () => db.sqlite.prepare("SELECT rowid, * FROM open_scores WHERE id = 'win'").get();
  const previous = row();
  db.sqlite.exec(readFileSync("drizzle/0016_open_input_method.sql", "utf8"));
  expect(row()).toEqual({ ...previous, method: "roman" });
  expect(() => db.sqlite.exec("UPDATE open_scores SET method = 'type'")).toThrow();
  db.sqlite.close();
});
