// 'now' is fixed for a SQLite step. Rounding avoids truncating e.g. 123.999ms
// to the previous millisecond after conversion from SQLite's floating seconds.
export const NOW = "CAST(round(unixepoch('subsec')*1000) AS INTEGER)";

// D1 has numbered bindings only. Reuse a binding each time the same field
// occurs, and bind arrays as JSON rather than creating N placeholders.
export function statement(db: D1Database, sql: string, fields: object) {
  const keys: string[] = [];
  const query = sql.replace(/:([a-zA-Z]\w*)/g, (_, key: string) => {
    if (!keys.includes(key)) keys.push(key);
    return "?" + (keys.indexOf(key) + 1);
  });
  const prepared = db.prepare(query);
  if (!keys.length) return prepared;
  return prepared.bind(...keys.map(key => {
    const value = (fields as Record<string, unknown>)[key];
    if (value === undefined) throw new Error("Missing SQL parameter " + key);
    if (typeof value === "boolean") return Number(value);
    return value !== null && typeof value === "object" ? JSON.stringify(value) : value;
  }));
}

export const authenticated = `EXISTS (
  SELECT 1 FROM room_live_logins l JOIN users u ON u.id=l.user_id
  WHERE l.login_key=:key AND l.user_id=:userId AND l.expires_at=:expires AND l.expires_at>${NOW}
)`;

// Approval is independent of the signed login and of any individual
// tournament. Never use the organizer predicate for ordinary player seats.
export const approved = (id: ":userId" | "t.owner_id") =>
  `EXISTS (SELECT 1 FROM tournament_organizers a WHERE a.user_id=${id} AND a.status='approved')`;
export const organizer = `${authenticated} AND ${approved(":userId")}`;

export const registerLogin = `INSERT OR IGNORE INTO room_live_logins(login_key,user_id,expires_at)
  SELECT :key,CASE WHEN login_generation=0 THEN id END,:expires
  FROM users WHERE id=:userId AND :expires>${NOW}`;

// Only generation zero can have a valid signature without a recorded login.
// Later logins are registered at issue and retired atomically with the reset.
export const currentLogin = `EXISTS (
  SELECT 1 FROM users u LEFT JOIN room_live_logins l ON l.login_key=:key
  WHERE u.id=:userId AND u.login_generation=:generation AND :expires>${NOW}
    AND ((u.login_generation=0 AND l.login_key IS NULL) OR (l.user_id=u.id AND l.expires_at=:expires))
)`;
