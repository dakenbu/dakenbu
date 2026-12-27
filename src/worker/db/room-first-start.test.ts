import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createTestD1 } from "./d1.test-helper";

it("migrates surviving valid starts, then keeps only the earliest start per membership", () => {
  const { sqlite } = createTestD1();
  try {
    sqlite.exec(`
      DROP TRIGGER room_first_play_start;
      ALTER TABLE room_members DROP COLUMN first_play_started_at;
      INSERT INTO users (id,email,name,created_at) VALUES ('u','u@example.org','U',0);
      INSERT INTO rooms (id,owner_id,slug,name,notify_config_json,created_at)
        VALUES ('r','u','lab','R','{}',0),('other','u','other','O','{}',0);
      INSERT INTO room_members (id,room_id,anonymous_token,nickname,created_at)
        VALUES ('m','r','a','M',10),('new','r','b','N',10);
      INSERT INTO word_packs (id,title,created_at) VALUES ('p','P',0);
      INSERT INTO play_sessions VALUES
        ('early','r','m','p',9,100,0),('other','other','m','p',10,100,0),
        ('later','r','m','p',21,100,0),('first','r','m','p',15,100,1);
    `);
    sqlite.exec(readFileSync("drizzle/0018_room_first_start.sql", "utf8"));
    const first = (id: string) => sqlite.prepare("SELECT first_play_started_at AS t FROM room_members WHERE id=?").get(id)?.t;
    expect(first("m")).toBe(15);
    expect(first("new")).toBeNull();
    sqlite.exec(`INSERT INTO play_sessions VALUES
      ('next','r','m','p',22,100,0),('out-of-order','r','m','p',12,100,0),
      ('wrong-room','other','new','p',11,100,0),('too-early','r','new','p',9,100,0)`);
    expect(first("m")).toBe(12);
    expect(first("new")).toBeNull();
    sqlite.exec(`INSERT INTO play_sessions VALUES ('exact','r','new','p',10,100,0);
      DELETE FROM play_sessions;`);
    expect(first("m")).toBe(12);
    expect(first("new")).toBe(10);
    sqlite.exec("DELETE FROM rooms WHERE id='r'");
    expect(first("m")).toBeUndefined();
  } finally { sqlite.close(); }
});
