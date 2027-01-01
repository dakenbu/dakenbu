// Run after npm run build. See docs/error-message-audit.md for scenarios and interpretation.
// Each case owns a disposable Worker, database and browser. Never log forms or request bodies.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { matchBrowser } from "./live-browser.mjs";
import { localWorker, migrateTestDatabase, sessionSecret } from "./local-worker.mjs";
import { signSessionToken } from "../src/worker/lib/crypto.ts";

// Isolate the Worker as well as Chrome. The optional fake mail binding records counts only.
const localOnly = `
  import app from "./worker.js";
  export * from "./worker.js";
  globalThis.fetch = async () => { throw new Error("No outbound traffic"); };
`;

const button = (page, name) => page.getByRole("button", { name, exact: true });
const visibleText = (locator) =>
  locator.evaluateAll((nodes) =>
    nodes
      .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility === "visible")
      .map((el) => el.innerText.trim())
      .filter(Boolean),
  );
const observe = (step, values) => console.log(JSON.stringify({ step, ...values }));

async function run(label, scenario, moduleWrapper = localOnly + "export default app;") {
  const worker = localWorker({ moduleWrapper });
  let browser;
  try {
    const { origin } = await worker.ready;
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    const db = await worker.getD1Database("DB");
    await migrateTestDatabase(db);
    browser = await matchBrowser(origin);
    const page = await browser.newPage({ locale: "ja-JP" });
    page.setDefaultTimeout(9000);
    let errors = 0;
    page.on("pageerror", () => {
      errors++;
    });
    await page
      .context()
      .route("**/*", (route) =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
      );
    observe(label, { chrome: browser.version() });
    await scenario({ db, page, origin });
    await page.unrouteAll({ behavior: "wait" });
    assert.equal(errors, 0);
  } finally {
    try {
      await browser?.close();
    } finally {
      await worker.dispose();
    }
  }
}

const hostSql = "INSERT INTO users(id,email,name,created_at) VALUES('host','host@example.invalid','先生',0)";

async function localHost({ page, origin }) {
  const value = await signSessionToken({ uid: "host", exp: Date.now() + 300000 }, sessionSecret);
  await page.context().addCookies([{ name: "dakenbu_session", value, url: origin, httpOnly: true }]);
}

async function seedRoom(db) {
  await db.batch([
    db.prepare(hostSql),
    db.prepare(
      "INSERT INTO rooms(id,owner_id,slug,name,notify_config_json,created_at) VALUES('room','host','lab','練習室','{}',0)",
    ),
    db.prepare("INSERT INTO word_packs(id,room_id,title,created_at) VALUES('words','room','練習用',0)"),
    ...["a", "b", "c"].map((key, i) =>
      db.prepare("INSERT INTO words(id,pack_id,display,reading,sort_order) VALUES(?1,'words',?1,?1,?2)").bind(key, i),
    ),
  ]);
}

async function join({ page, origin }, training = false) {
  await page.goto(origin + "/r/lab");
  await page.locator("[name=nickname]").fill("練習生");
  await button(page, training ? "基礎練習をする" : "入室する").click();
}

// Lose the first mutation before dispatch or after the actual local write. Compare the
// original body to the retry without storing it in the observation log.
async function interrupt(page, url, phase, method = "POST") {
  let first,
    same = true,
    calls = 0,
    confirmed = false;
  await page.route(url, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    const body = route.request().postData();
    calls++;
    if (calls > 1) {
      same &&= body === first;
      return route.continue();
    }
    first = body;
    if (phase !== "before") {
      // Do not propagate Playwright errors which may include headers.
      const response = await route.fetch({ maxRedirects: 0 }).catch(() => null);
      confirmed = response?.ok() ?? false;
    }
    await route.abort("failed");
  });
  return () => ({ calls, confirmed, same: calls > 1 ? same : null });
}

async function score(fixture, course, phase, action = "retry") {
  const { page, db, origin } = fixture;
  const open = course === "open";
  if (!open) await seedRoom(db);
  await page.clock.install();
  await page.addInitScript(() => {
    localStorage.setItem("dakenbu_sound_enabled", "false");
    window.practiceTime = 100;
    performance.now = () => window.practiceTime;
  });
  if (open) await page.goto(origin + "/open/quantum");
  else await join(fixture);
  const send = await interrupt(page, origin + (open ? "/api/open/quantum/v2/scores" : "/api/r/lab/scores"), phase);
  const count = () =>
    db.prepare(open ? "SELECT COUNT(*) AS n FROM open_scores" : "SELECT COUNT(*) AS n FROM scores").first("n");
  const advance = async (ms) => {
    await page.evaluate((ms) => {
      window.practiceTime += ms;
    }, ms);
    await page.clock.fastForward(ms);
  };
  const startAndType = async () => {
    await (open ? page.locator(".exercise-start") : page.getByRole("button", { name: /で開始/ })).click();
    await page.locator(".start-countdown").waitFor();
    for (let n = 0; n < 3; n++) await advance(1000);
    const cursor = page.locator(open ? ".prompt-cursor" : ".animate-caret");
    await cursor.waitFor();
    await page.keyboard.press(await cursor.innerText());
  };
  await startAndType();
  // As in check-open-kana, age only this test's one session to match the page clock.
  await db
    .prepare(
      open
        ? "UPDATE open_play_sessions SET started_at=started_at-63000, expires_at=expires_at-63000"
        : "UPDATE play_sessions SET started_at=started_at-63000, expires_at=expires_at-63000",
    )
    .run();
  await advance(60000);
  const nickname = page.locator("#open-nickname-input");
  if (open) {
    const submit = button(page, "番付に登録");
    await submit.click();
    const warning = page.locator(".open-register-box [role=alert]");
    await warning.waitFor();
    observe("empty", { text: await visibleText(warning), calls: send().calls });
    await nickname.fill("練習生");
    const optOut = page.locator(".open-register-box input[type=checkbox]");
    if (await optOut.count()) await optOut.check();
    await submit.click();
  }
  const retry = button(page, open ? "同じ内容で再送" : "記録を再送");
  await retry.waitFor();
  const rows = await count();
  observe("interrupted", {
    ...send(),
    rows,
    text: await visibleText(page.getByRole("alert")),
    ...(open && { retained: (await nickname.inputValue()) === "練習生", locked: await nickname.isDisabled() }),
  });
  assert.equal(send().calls, 1);
  assert.equal(send().confirmed, phase === "after");
  assert.equal(rows, phase === "after" ? 1 : 0);
  if (action === "close") {
    observe("options", {
      text: await visibleText(
        page.locator(".open-register-box p").filter({ hasText: /登録済みの記録|取り消されません/ }),
      ),
    });
    await button(page, "再送せずに記録票を閉じる").click();
    await page.locator(".exercise-start").waitFor();
    observe("closed", {
      ...send(),
      rows: await count(),
      form: await nickname.count(),
      nameSaved: await page.evaluate(() => localStorage.getItem("dakenbu_open_nickname") !== null),
    });
    // Finish another round in the same page solely to inspect the form. Do not register.
    await startAndType();
    await advance(60000);
    await nickname.waitFor();
    observe("next-round", {
      ...send(),
      rows: await count(),
      retained: (await nickname.inputValue()) === "練習生",
      locked: await nickname.isDisabled(),
      retry: await retry.count(),
    });
    assert.equal(send().calls, 1);
    assert.equal(await count(), rows);
    return;
  }
  if (action === "lookup") {
    // New submissions have expired in both modes. A committed score can still be confirmed.
    await db
      .prepare(
        open
          ? "UPDATE open_play_sessions SET started_at=started_at-420000, expires_at=expires_at-420000"
          : "UPDATE play_sessions SET started_at=started_at-420000, expires_at=expires_at-420000",
      )
      .run();
    await advance(420000);
    const reply = page.waitForResponse((r) => r.url().endsWith("/scores") && r.request().method() === "POST");
    await retry.click();
    const status = (await reply).status();
    await retry.waitFor({ state: "detached" });
    const receipt = page.locator(open ? ".open-register-done" : ".score-actions a").first();
    if (status < 300) await receipt.waitFor();
    else await page.getByRole("alert").first().waitFor();
    observe("lookup", {
      ...send(),
      status,
      rows: await count(),
      text: await visibleText(page.getByRole("alert")),
      receipt: await receipt.isVisible(),
      retry: await retry.count(),
    });
    assert.equal(send().calls, 2);
    assert.equal(send().same, true);
    assert.equal(await count(), rows);
    return;
  }
  if (action === "deadline") {
    // Observe the deadline in the client. Only the browser clock is advanced.
    if (open) {
      await page.clock.fastForward(66 * 60000 + 3000);
      await page.locator(".open-register-box[role=alert]").waitFor();
      observe("deadline", {
        ...send(),
        rows: await count(),
        text: await visibleText(page.getByRole("alert")),
        retry: await retry.count(),
      });
    } else {
      // Move the single test session past the result lookup deadline too.
      await db.prepare("UPDATE play_sessions SET started_at=started_at-4000000, expires_at=expires_at-4000000").run();
      const retryResponse = page.waitForResponse((r) => r.url().endsWith("/scores"));
      await retry.click();
      const status = (await retryResponse).status();
      await retry.waitFor({ state: "detached" });
      observe("deadline", {
        ...send(),
        status,
        rows: await count(),
        text: await visibleText(page.getByRole("alert")),
        retry: await retry.count(),
      });
    }

    assert.equal(await count(), rows);
    return;
  }
  // After a successful registration, independently lose the next ranking GET.
  const interruptList = open && phase === "after";
  const ranking = origin + "/api/open/quantum/ranking";
  if (interruptList) await page.route(ranking, (route) => route.abort(), { times: 1 });
  const done = page.waitForResponse((r) => r.url().endsWith("/scores") && r.request().method() === "POST");
  await retry.click();
  assert.ok((await done).ok());
  await retry.waitFor({ state: "detached" });
  await (open ? page.locator(".open-register-done") : button(page, "もう一度打つ")).waitFor();
  if (interruptList) {
    const refresh = button(page, "番付を再読み込み");
    await refresh.waitFor();
    observe("ranking-failed", {
      rows: await count(),
      text: await visibleText(page.getByRole("alert")),
      registered: await page.locator(".open-register-done").isVisible(),
    });
    const read = page.waitForResponse((r) => r.url() === ranking && r.request().method() === "GET");
    await refresh.click();
    assert.ok((await read).ok());
    await page.locator(".open-ranking tbody").waitFor();
  }
  observe("retried", {
    ...send(),
    rows: await count(),
    warnings: await visibleText(page.getByRole("alert")),
    receipt: open
      ? await visibleText(page.locator(".open-register-done > div").first())
      : await visibleText(page.locator(".score-actions a")),
  });
  assert.equal(send().calls, 2);
  assert.equal(send().same, true);
  assert.equal(await count(), 1);
}

async function pass(fixture, phase) {
  const { page, db, origin } = fixture;
  await seedRoom(db);
  // Complete the introduction in this fixture before selecting the first exam.
  await page.route(
    origin + "/api/r/lab/join",
    async (route) => {
      const response = await route.fetch({ maxRedirects: 0 }).catch(() => null);
      if (!response?.ok()) return route.abort();
      const id = await db.prepare("SELECT id FROM room_members").first("id");
      await page.evaluate(
        (id) =>
          localStorage.setItem(
            "dakenbu_training_v1:" + id,
            JSON.stringify({
              guide: true,
              completed: ["intro"],
              resume: "middle",
              exams: {},
            }),
          ),
        id,
      );
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  const url = origin + "/api/r/lab/training/passes";
  const notice = phase === "failed" || phase === "skipped";
  let calls = 0;
  if (notice) {
    // Save in local D1, then substitute the notification receipt for the UI only.
    // This room has no destination and never delivers an actual notification.
    await page.route(url, async (route) => {
      calls++;
      const response = await route.fetch({ maxRedirects: 0 }).catch(() => null);
      if (!response?.ok()) return route.abort();
      await route.fulfill({ json: { status: phase } });
    });
  }
  const send = notice ? null : await interrupt(page, url, phase);
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM room_training_passes").first("n");
  await join(fixture, true);
  await button(page, "5級の力だめし").click();
  await page.locator(".drill-spelling input:focus").waitFor();
  for (let i = 0; i < 8; i++) await page.keyboard.type(await page.locator(".drill-spelling > div").innerText());
  await page.getByRole("heading", { name: "5級に合格しました" }).waitFor();
  const again = button(page, "もう一度保存する");
  if (notice) {
    const receipt = page.getByRole("status").filter({ hasText: /合格を記録しました/ });
    await receipt.first().waitFor();
    observe("notice", { calls, rows: await count(), text: await visibleText(receipt), retry: await again.count() });
    assert.equal(calls, 1);
    assert.equal(await count(), 1);
    return;
  }
  const receipt = page.getByRole("status").filter({ hasText: /合格.*(?:記録しました|記録済み)/ });
  const checked = phase === "after";
  if (checked) await receipt.first().waitFor();
  else await again.waitFor();
  const rows = await count();
  const saved = await page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.startsWith("dakenbu_training_v2:"));
    return key
      ? Object.values(JSON.parse(localStorage.getItem(key)).exams ?? {}).filter((mark) => mark?.length).length
      : 0;
  });
  observe("interrupted", {
    ...send(),
    rows,
    saved,
    text: await visibleText(checked ? receipt : page.getByRole("status").filter({ has: again })),
  });
  assert.equal(send().calls, 1);
  assert.equal(send().confirmed, phase === "after");
  assert.equal(rows, phase === "after" ? 1 : 0);
  if (checked) {
    assert.equal(await again.count(), 0);
    observe("confirmed", { ...send(), rows: await count(), retry: await again.count() });
    return;
  }
  await again.click();
  await again.waitFor({ state: "detached" });
  await receipt.first().waitFor();
  observe("retried", { ...send(), rows: await count(), text: await visibleText(receipt) });
  assert.equal(send().calls, 2);
  assert.equal(send().same, true);
  assert.equal(await count(), 1);
}

async function roman({ page, origin }, phase) {
  const initial = page.getByRole("button", { name: /仮入部を始める/ });
  const exam = button(page, "5級の力だめし");
  await page.addInitScript(() => {
    const get = Storage.prototype.getItem,
      set = Storage.prototype.setItem;
    let fail = sessionStorage.getItem("fail"),
      count = 0;
    sessionStorage.removeItem("fail");
    Storage.prototype.getItem = function (k) {
      if (k === "dakenbu_training_v2" && fail === "read") {
        fail = "";
        count++;
        throw new DOMException("unavailable", "SecurityError");
      }
      return get.call(this, k);
    };
    Storage.prototype.setItem = function (k, v) {
      if (/^dakenbu_training_v[12]$/.test(k) && fail === "write") {
        count++;
        throw new DOMException("unavailable", "QuotaExceededError");
      }
      return set.call(this, k, v);
    };
    window.setFailure = (x) => {
      fail = x;
    };
    window.check = () => ({
      count,
      stored: !!JSON.parse(get.call(localStorage, "dakenbu_training_v2") || "{}").completed?.includes("intro"),
    });
  });
  await page.goto(origin + "/training");
  await initial.waitFor();
  const report = async (step) =>
    observe(step, {
      ...(await page.evaluate(() => window.check())),
      initial: await initial.isVisible(),
      exam: (await exam.isVisible()) && (await exam.isEnabled()),
      text: await visibleText(page.locator(".drill [role=alert],.drill [role=status]")),
      note: await visibleText(page.locator("#drill-personal-info")),
    });
  if (phase !== "read") await page.evaluate(() => window.setFailure("write"));
  await initial.click();
  await page.locator(".drill-spelling input:focus").waitFor();
  await page.keyboard.type("fjjffjfj");
  const save = button(page, "今回の結果を保存し直す");
  if (phase === "read") {
    await button(page, "練習一覧へ").click();
    await page.waitForFunction(() => window.check().stored);
  } else {
    await save.waitFor();
    assert.equal(await page.locator("button[aria-describedby=training-result]").count(), 0);
  }
  await report("after-trial");
  if (phase === "read") {
    await page.evaluate(() => sessionStorage.setItem("fail", "read"));
    await page.reload();
    const reread = button(page, "進捗を読み直す");
    await reread.waitFor();
    await report("first-read");
    await reread.click();
    await exam.waitFor();
    await report("recovered");
  } else if (phase === "update") {
    await page.route(origin + "/api/training/version", (r) => r.fulfill({ json: { version: "0".repeat(64) } }), {
      times: 1,
    });
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    const reload = button(page, "ページを再読み込み");
    const retry = button(page, "英字・ローマ字の結果を再保存");
    await retry.waitFor();
    assert.equal(await reload.count(), 0);
    assert.equal((await page.evaluate(() => window.check())).stored, false);
    observe("update", {
      text: (await page.locator(".drill").innerText()).slice(0, 300),
      ...(await page.evaluate(() => window.check())),
    });
    await page.evaluate(() => window.setFailure(""));
    await retry.click();
    await reload.waitFor();
    assert.equal((await page.evaluate(() => window.check())).stored, true);
    await Promise.all([page.waitForEvent("domcontentloaded"), reload.click()]);
    await exam.waitFor();
    await report("after-update");
    assert.equal(await exam.isEnabled(), true);
  } else {
    await page.evaluate(() => window.setFailure(""));
    await save.click();
    await button(page, "練習一覧へ").click();
    await exam.click();
    await page.locator(".drill-spelling input:focus").waitFor();
    await page.waitForFunction(() => window.check().stored);
    observe("exam", {
      ...(await page.evaluate(() => window.check())),
      text: await visibleText(page.locator(".drill [role=alert],.drill [role=status]")),
    });
  }
}

async function creation(f, phase) {
  const { page, db, origin } = f;
  await db.prepare(hostSql).run();
  await localHost(f);
  await page.clock.install();
  await page.goto(origin + "/dashboard");
  const fields = page.locator("form input");
  await fields.first().fill("下書き");
  await fields.nth(1).fill("合言葉");
  const submit = button(page, "作成してメンバーを招待");
  const send = await interrupt(page, origin + "/api/rooms", phase);
  const report = async (step) =>
    observe(step, {
      ...send(),
      rows: await db.prepare("SELECT COUNT(*) AS n FROM rooms").first("n"),
      form: (await fields.count()) === 2,
      empty:
        (await fields.count()) === 2 &&
        (await fields.first().inputValue()) === "" &&
        (await fields.nth(1).inputValue()) === "",
      fieldsKept:
        (await fields.count()) === 2 &&
        (await fields.first().inputValue()) === "下書き" &&
        (await fields.nth(1).inputValue()) === "合言葉",
      text: await visibleText(page.locator("[role=alert], form [role=status]")),
    });
  await submit.click();
  await page.getByRole("alert").waitFor();
  await report("creation");
  assert.equal(send().confirmed, phase === "after");
  await page.clock.fastForward(86401000);
  await submit.click();
  await page.getByText(/確認期限が過ぎました/).waitFor();
  await report("expired");
  await button(page, "ルーム一覧を更新").click();
  await page.getByText(/一覧を更新しました/).waitFor();
  await page.getByText(phase === "before" ? "まだルームがありません" : "下書き", { exact: true }).first().waitFor();
  await report("checked");
  assert.ok((await fields.first().inputValue()) === "下書き" && (await fields.nth(1).inputValue()) === "合言葉");
  assert.equal(send().calls, 1);
}

// Keep the registration logic and replace only mail delivery with a counter.
// There is no real mailbox and no address, password or link in the counter.
const testMail =
  localOnly +
  `
  export default {
    fetch(request, env, ctx) {
      const EMAIL = { async send() {
        await env.DB.prepare("INSERT INTO deliveries DEFAULT VALUES").run();
        return { messageId: "local" };
      } };
      return app.fetch(request, { ...env, EMAIL }, ctx);
    }
  };
`;

async function registration({ db, origin, page }) {
  await db.prepare("CREATE TABLE deliveries (n INTEGER PRIMARY KEY)").run();
  const counts = () =>
    db
      .prepare(
        `SELECT
    (SELECT count(*) FROM deliveries) AS deliveries,
    (SELECT count(*) FROM pending_registrations) AS pending,
    (SELECT count(*) FROM users) AS accounts`,
      )
      .first();
  const url = origin + "/api/auth/register";
  const warning = page.getByRole("alert");
  const email = "example@example.invalid";
  await page.goto(origin + "/login?mode=register");
  await page.locator("#auth-name").fill("練習生");
  await page.locator("#auth-email").fill(email);
  await page.locator("#auth-password").fill(crypto.randomUUID());
  let calls = 0,
    accepted = 0;
  await page.route(url, async (route) => {
    if (++calls === 2) return route.continue();
    const response = await route.fetch({ maxRedirects: 0 }).catch(() => null);
    accepted += Number(response?.status() === 202);
    await route.abort("failed");
  });
  const submit = page.locator("form button[type=submit]");
  await submit.click();
  await warning.waitFor();
  observe("registration", {
    ...(await counts()),
    text: await visibleText(warning),
    emailKept: (await page.locator("#auth-email").inputValue()) === email,
    nameKept: (await page.locator("#auth-name").inputValue()) === "練習生",
  });
  assert.equal(calls, 1);
  assert.match(await warning.innerText(), /受信箱/);
  // Deliberately use the still-available actions only against the fake mail binding.
  await submit.click();
  const resend = button(page, "確認メールを再送する");
  await resend.waitFor();
  observe("registered-again", {
    ...(await counts()),
    text: await visibleText(page.getByRole("heading", { level: 1 })),
  });
  await resend.click();
  await warning.waitFor();
  observe("resent", { ...(await counts()), text: await visibleText(warning) });
  assert.equal(accepted, 2);
  assert.equal(calls, 3);
  assert.match(await warning.innerText(), /受信箱/);
  assert.doesNotMatch(await page.locator("main").innerText(), /再送しました|送信しました/);
  await button(page, "入力画面に戻る").click();
  observe("back", {
    ...(await counts()),
    emailKept: (await page.locator("#auth-email").inputValue()) === email,
    warnings: await visibleText(warning),
  });
}

async function resetRequest({ origin, page }) {
  // Isolate the request form. No mail or account is required for this UI-only check.
  await page.route(origin + "/api/auth/me", (route) =>
    route.fulfill({
      json: { user: null, googleEnabled: false, passwordResetEnabled: true },
    }),
  );
  let calls = 0;
  await page.route(origin + "/api/auth/password-reset/request", (route) => {
    calls++;
    return route.abort();
  });
  await page.goto(origin + "/login?mode=reset");
  const submit = button(page, "再設定メールを申し込む");
  const field = page.locator('input[name="email"]');
  await submit.click();
  await page.getByRole("alert").waitFor();
  observe("empty", {
    calls,
    text: await visibleText(page.getByRole("alert")),
    focused: await field.evaluate((e) => e === document.activeElement),
  });
  await field.fill("example@example.invalid");
  await submit.click();
  const edit = button(page, "宛先を訂正する・再送を申し込む");
  await edit.waitFor();
  observe("unknown", { calls, text: await visibleText(page.locator("section [role=status]")) });
  await edit.click();
  observe("edit", { calls, empty: (await field.inputValue()) === "" });
}

// This new database has only one fictional, passwordless host and no rooms.
async function deletion(f, phase) {
  const { db, page, origin } = f;
  await db.prepare(hostSql).run();
  await localHost(f);
  await page.goto(origin + "/dashboard");
  const draft = page
    .locator("form")
    .filter({ has: button(page, "作成してメンバーを招待") })
    .locator("input")
    .first();
  await draft.fill("下書き");
  await button(page, "アカウントを削除").click();
  const submit = button(page, "完全に削除する");
  const send = await interrupt(page, origin + "/api/auth/account", phase, "DELETE");
  const report = async (step) =>
    observe(step, {
      ...send(),
      accounts: await db.prepare("SELECT COUNT(*) AS n FROM users").first("n"),
      text: await visibleText(page.getByRole("alert").or(page.getByRole("status").filter({ hasText: /同じアカウントでログイン中/ }))),
      login: await page.getByRole("link", { name: "ログインし直す" }).isVisible(),
      draftVisible: await draft.isVisible(),
      draftKept: (await draft.isVisible()) && (await draft.inputValue()) === "下書き",
    });
  page.once("dialog", (dialog) => void dialog.dismiss());
  await submit.click();
  await report("dismissed");
  assert.equal(send().calls, 0);
  page.once("dialog", (dialog) => void dialog.accept());
  await submit.click();
  await page.getByRole("alert").waitFor();
  await report("unknown");
  assert.equal(send().confirmed, phase === "after");
  await button(page, "ログイン状態を確認").click();
  if (phase === "before") await page.getByText(/同じアカウントでログイン中/).waitFor();
  else await page.getByRole("link", { name: "ログインし直す" }).waitFor();
  await report("checked");
  assert.equal(await draft.isVisible(), phase === "before");
  assert.equal(send().calls, 1);
}

async function editor(f, tab) {
  const { page, origin, db } = f;
  await seedRoom(db);
  await db
    .prepare(
      `INSERT INTO room_webhooks(id,room_id,provider,encrypted_url,url_hint,enabled,created_at,updated_at)
    VALUES ('test','room','slack','invalid','placeholder',0,0,0)`,
    )
    .run();
  await localHost(f);
  await page.goto(origin + "/dashboard/rooms/room?tab=" + tab);
  await page.getByRole("heading", { name: "練習室", exact: true }).waitFor();
}

async function notification(f) {
  const { page, origin } = f;
  await editor(f, "webhook");
  for (const [action, label] of [
    ["test", "テスト送信"],
    ["digest", "週次まとめを今すぐ送信"],
  ]) {
    let calls = 0;
    const cmd = button(page, label);
    await page.route(origin + "/api/rooms/room/webhook/" + action, (route) => {
      calls++;
      return action === "test"
        ? route.abort()
        : route.fulfill({ status: 400, json: { error: "模擬応答", code: "delivery_unconfirmed" } });
    });
    await cmd.click();
    await button(page, "確認しました").waitFor();
    const snapshot = async () => ({
      calls,
      text: await visibleText(page.getByRole("alert")),
      disabled: await cmd.isDisabled(),
      bothDisabled:
        (await button(page, "テスト送信").isDisabled()) &&
        (await button(page, "週次まとめを今すぐ送信").isDisabled()),
    });
    observe(action, await snapshot());
    await button(page, "確認しました").click();
    observe("ack", await snapshot());
  }
}

async function settings(f, phase) {
  const { page, origin, db } = f;
  await editor(f, "settings");
  const field = page.locator("form input[required]").first();
  await field.fill("変更中");
  const url = origin + "/api/rooms/room";
  const patch = await interrupt(page, url, phase, "PATCH");
  const save = button(page, "基本設定を保存");
  await save.click();
  const alert = page.getByRole("alert").filter({ hasText: /保存結果/ });
  await alert.waitFor();
  await page.locator("[aria-busy=true]").first().waitFor({ state: "hidden" });
  const snapshot = async () => ({
    ...patch(),
    text: await visibleText(alert),
    changed: (await db.prepare("SELECT name FROM rooms").first("name")) === "変更中",
    headingChanged: await page.getByRole("heading", { name: "変更中", exact: true }).isVisible(),
    draftKept: (await field.inputValue()) === "変更中",
  });
  const observed = await snapshot();
  observe("basic-" + phase, observed);
  assert.match(await alert.innerText(), /ページ上部のルーム名/);
  assert.equal(observed.headingChanged, phase === "after");
  assert.equal(observed.draftKept, true);
  assert.equal(patch().confirmed, phase === "after");
  await save.click();
  await page.getByText("基本設定を保存しました", { exact: true }).waitFor();
  observe("saved", await snapshot());
}

async function keyReload(f) {
  const { page, origin, db } = f;
  await editor(f, "settings");
  const field = page.locator("form input[required]").first();
  const storedName = () => db.prepare("SELECT name FROM rooms WHERE id='room'").first("name");
  const initial = await storedName();
  assert.equal(initial, "練習室");
  assert.ok((await field.inputValue()) === initial);
  await field.fill("変更中");
  const url = origin + "/api/rooms/room";
  let calls = 0;
  await page.route(url + "/ranking-key", (r) => {
    calls++;
    return r.abort();
  });
  await page.route(url, (r) => r.abort(), { times: 1 });
  await button(page, "有効にしてキーを発行").click();
  const retry = button(page, "もう一度試す");
  await retry.waitFor();
  const snapshot = async () => ({
    calls,
    alerts: await visibleText(page.locator("[role=alert]")),
    copy: await visibleText(page.locator("section [role=status]").filter({ hasText: /番付APIの変更結果|設定を再取得|新しいキーが有効/ })),
    kept: (await field.inputValue()) === "変更中",
    matchesInitial: (await field.inputValue()) === initial,
    storedUnchanged: (await storedName()) === initial,
    blocked: await field.evaluate((el) => !!el.closest("[inert]")),
  });
  observe("reload-both", await snapshot());
  const read = page.waitForResponse((r) => r.url() === url && r.request().method() === "GET" && r.ok());
  await retry.click();
  await read;
  await retry.waitFor({ state: "detached" });
  await page.waitForFunction(() => !document.querySelector("form input[required]")?.closest("[inert]"));
  await page.getByText(/再取得しました。番付APIは無効/).waitFor();
  observe("after-get", await snapshot());
  assert.equal((await snapshot()).kept, true);
  assert.equal(calls, 1);
}

async function importCsv(f) {
  const { page, db } = f;
  await editor(f, "packs");
  const storedWords = async () =>
    (
      await db
        .prepare("SELECT id, display, reading, hint, sort_order FROM words WHERE pack_id='words' ORDER BY sort_order")
        .all()
    ).results;
  const original = await storedWords();
  assert.equal(original.length, 3);
  await button(page, "編集").click();
  const title = page.getByPlaceholder(/例：機械学習研究室/);
  await title.fill("下書き");
  await button(page, "CSV / AI出力から一括取込").click();
  const field = page.getByLabel("CSV・TSV・Markdown 表を貼り付け");
  const file = page.locator("input[type=file]");
  const choose = (buffer) => file.setInputFiles({ name: "sample.csv", mimeType: "text/csv", buffer });
  const valid = "論文,ろんぶん\n書籍,しょせき";
  const importButton = page.getByRole("button", { name: /有効な .*問を取り込む/ });
  for (const [label, bytes] of [
    ["oversize", Buffer.alloc(256 * 1024 + 1, 65)],
    ["encoding", Buffer.of(0xff)],
  ]) {
    await field.fill(valid);
    await button(page, "有効な 2 問を取り込む").waitFor();
    await choose(bytes);
    const alert = page.getByRole("alert");
    await alert.first().waitFor();
    observe(label, {
      text: await visibleText(alert),
      remaining: (await field.inputValue()).length,
      enabled: await importButton.isEnabled(),
      titleKept: (await title.inputValue()) === "下書き",
    });
  }
  await choose(Buffer.from(valid));
  // The previous preview can have the same count while the file is loading.
  await page.waitForFunction(() => !document.querySelector("input[type=file]")?.disabled);
  await button(page, "有効な 2 問を取り込む").waitFor();
  observe("csv-fixed", {
    warnings: await visibleText(page.getByRole("alert")),
    matches: (await field.inputValue()) === valid,
    enabled: await importButton.isEnabled(),
  });
  await importButton.click();
  await field.waitFor({ state: "detached" });
  const rows = await page
    .getByPlaceholder("表示（例：勾配降下法）")
    .evaluateAll((inputs) =>
      inputs.map((input) => Array.from(input.parentElement.querySelectorAll("input"), (e) => e.value)),
    );
  const expected = [
    ...original.map((word) => [word.display, word.reading, word.hint ?? ""]),
    ["論文", "ろんぶん", ""],
    ["書籍", "しょせき", ""],
  ];
  const stored = await storedWords();
  observe("imported", {
    editorRows: rows.length,
    allFieldsMatch: isDeepStrictEqual(rows, expected),
    titleKept: (await title.inputValue()) === "下書き",
    stored: stored.length,
    originalRowsIntact: isDeepStrictEqual(stored, original),
  });
  assert.ok(isDeepStrictEqual(rows, expected));
  assert.ok(isDeepStrictEqual(stored, original));
}

async function erase({ page, origin }) {
  await page.addInitScript(() => {
    const keys = ["dakenbu_overtime_v1", "dakenbu_overtime_jis_kana_v1"];
    const pack = "preset-ja-daily";
    for (const key of keys) localStorage.setItem(key, JSON.stringify({ pack, best: { [pack]: 88 } }));
    const remove = Storage.prototype.removeItem;
    let first = true;
    Storage.prototype.removeItem = function (key) {
      if (first && this === localStorage && key === keys[1]) {
        first = false;
        throw new DOMException("unavailable", "SecurityError");
      }
      return remove.call(this, key);
    };
    window.present = () => keys.map((k) => localStorage.getItem(k) !== null);
  });
  page.on("dialog", (d) => void d.accept());
  await page.goto(origin + "/practice/overtime");
  await page.locator(".overtime-storage summary").click();
  const clear = button(page, "延長戦の記録を消す");
  await clear.click();
  const message = page.locator(".overtime-storage [role=status]");
  await message.filter({ hasText: /消せません/ }).waitFor();
  observe("partial", { text: await visibleText(message), present: await page.evaluate(() => window.present()) });
  await clear.click();
  await message.filter({ hasText: /延長戦の記録を消しました/ }).waitFor();
  observe("erased", { text: await visibleText(message), present: await page.evaluate(() => window.present()) });
}

async function directory(f) {
  const { db, page, origin } = f;
  await seedRoom(db);
  await page.route(origin + "/api/r/lab", (r) => r.abort(), { times: 1 });
  await page.goto(origin + "/r/lab");
  const retry = button(page, "ルームを再読み込み");
  await retry.waitFor();
  observe("unavailable", { text: await visibleText(page.locator("h1").locator("..")) });
  await retry.click();
  await page.locator("[name=nickname]").fill("練習生");
  await page.route("**/api/r/lab/packs/*/words", (r) => r.abort(), { times: 1 });
  await button(page, "入室する").click();
  const alert = page.getByRole("alert");
  await alert.waitFor();
  const pack = page.locator("button[class*='-mb-px']").first();
  const member = () => db.prepare("SELECT COUNT(*) AS n FROM room_members").first("n");
  observe("pack", { text: await visibleText(alert), member: await member(), first: await pack.innerText() });
  await pack.click();
  const start = page.getByRole("button", { name: /で開始/ });
  await start.waitFor();
  observe("pack-ok", { text: await visibleText(alert), member: await member(), ready: await start.isEnabled() });
  await page.route("**/api/r/lab/ranking*", (r) => r.abort(), { times: 1 });
  await page.goto(origin + "/r/lab/ranking");
  const ranking = button(page, "番付を再読み込み");
  await ranking.waitFor();
  observe("ranking", { text: await visibleText(alert) });
  await ranking.click();
  await page.getByText(/まだ記録がありません/).waitFor();
  observe("ranking-ok", { text: await visibleText(alert), member: await member() });
  await page.goto(origin + "/r/empty-room");
  await retry.waitFor();
  observe("missing", { text: await visibleText(page.locator("h1").locator("..")) });
  assert.equal(await page.getByText(/招待元にルームのURL/).isVisible(), true);
  const again = page.waitForResponse((r) => r.url().endsWith("/api/r/empty-room"));
  await retry.click();
  observe("missing-retry", { status: (await again).status() });
  await retry.waitFor();
  observe("missing-after", { text: await visibleText(page.locator("h1").locator("..")) });
  const response = await page.goto(origin + "/no-such-page");
  observe("404", {
    status: response.status(),
    text: await visibleText(page.locator("main")),
    link: await page.locator("main a").first().getAttribute("href"),
  });
  await page.locator("main a").first().click();
  await page.waitForURL(origin + "/");
  observe("404-after", { home: page.url() === origin + "/" });
}

async function missingLink({ page, origin }) {
  for (const query of ["", "?token=", "?token=%20%20"]) {
    await page.goto(origin + "/verify-email" + query);
    const back = page.getByRole("link", { name: "ログイン・新規登録画面へ戻る" });
    await back.waitFor();
    const content = page.locator("main");
    if (!query) observe("verify-no-query", { text: await visibleText(content) });
    const message = await content.getByRole("alert").innerText();
    assert.match(message, /メールアドレスを確認できません/);
    assert.match(message, /最新の確認メール/);
    assert.equal(await content.locator('input[type="password"]').count(), 0);
    assert.doesNotMatch(await content.innerText(), /トークン|パスワードを入力/);
    await back.click();
    await page.locator("#auth-email").waitFor();
    if (!query) observe("form", { ready: true });
  }

  // Check the ordinary prompt without submitting a password.
  await page.goto(origin + "/verify-email?token=example");
  await page.locator("#verify-password").waitFor();
  await page.getByText(/仮登録時に設定したパスワードを入力/).waitFor();
  assert.equal(await page.getByRole("alert").count(), 0);
}

async function clipboard(f) {
  const { page, origin } = f;
  await page.addInitScript(() => {
    let n = 0;
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async () => {
          if (++n === 1) throw new Error("Denied");
        },
      },
    });
    document.execCommand = () => false;
    window.count = () => n;
  });
  await editor(f, "settings");
  await page.goto(origin + "/dashboard");
  const copy = button(page, "招待URLをコピー"),
    alert = page.getByRole("alert");
  await copy.click();
  await alert.waitFor();
  const report = async (step) =>
    observe(step, {
      calls: await page.evaluate(() => window.count()),
      manual: (await visibleText(alert)).some((text) => text.includes("手動でコピー") && text.endsWith("/r/lab")),
      alerts: await alert.count(),
    });
  await report("denied");
  await copy.click();
  await button(page, "URLをコピー済み").waitFor();
  await report("granted");
  assert.equal(await alert.count(), 0);
}

async function sound({ page, origin }, kind, failure) {
  const trial = kind === "trial";
  await page.addInitScript((failure) => {
    const key = "dakenbu_sound_enabled";
    if (sessionStorage.getItem("observed")) failure = "normal";
    sessionStorage.setItem("observed", "1");
    const { getItem, setItem } = Storage.prototype;
    const counts = { reads: 0, writes: 0, saved: 0 };
    window.soundSnapshot = () => ({ ...counts, stored: getItem.call(localStorage, key) });
    Storage.prototype.getItem = function (k) {
      if (this === localStorage && k === key && ++counts.reads === 1 && failure === "read") {
        throw new DOMException("Unavailable", "SecurityError");
      }
      return getItem.call(this, k);
    };
    Storage.prototype.setItem = function (k, value) {
      if (this !== localStorage || k !== key) return setItem.call(this, k, value);
      if (++counts.writes === 1 && failure === "write") throw new DOMException("Full", "QuotaExceededError");
      setItem.call(this, k, value);
      counts.saved++;
    };
  }, failure);
  const dialog = page.locator("dialog[open]");
  const toggle = trial ? dialog.locator("button[aria-pressed]") : dialog.getByRole("switch", { name: "打鍵音" });
  const open = async () => {
    if (trial) await page.locator("#lookup tbody tr").first().locator("button").first().click();
    else await button(page, kind === "open" ? "音の設定" : "練習設定").click();
    await dialog.waitFor();
  };
  const report = async (step) => {
    observe(step, {
      ...(await page.evaluate(() => window.soundSnapshot())),
      enabled: await toggle.getAttribute(trial ? "aria-pressed" : "aria-checked"),
      text: await visibleText(dialog.locator(trial ? "[role=alert]" : "footer span")),
      ...(trial && { notice: (await dialog.innerText()).includes("試し打ちは成績に残りません") }),
    });
  };
  await page.goto(origin + (trial ? "/guide/romaji" : kind === "open" ? "/open/quantum" : "/training"));
  await open();
  if (trial) await dialog.locator("input").fill("a");
  await report("opened");
  await toggle.click();
  await report("changed");
  await toggle.click();
  await report("retried");
  const counts = await page.evaluate(() => window.soundSnapshot());
  assert.equal(counts.writes, 2);
  assert.equal(counts.saved, failure === "write" ? 1 : 2);
  assert.equal(counts.stored, "true");
  if (trial) observe("typed", { kept: (await dialog.locator("input").inputValue()) === "a" });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await open();
  await report("reopened");
  await toggle.click();
  await page.reload();
  await open();
  await report("reloaded");
}

// A step reports observations, not a pass/fail decision about the wording.
const phases = ["before", "after"];
const groups = {
  async scores() {
    for (const course of ["room", "open"])
      for (const phase of phases) {
        await run(course + "-" + phase, (f) => score(f, course, phase));
        await run(course + "-" + phase + "-lookup", (f) => score(f, course, phase, "lookup"));
        await run(course + "-" + phase + "-deadline", (f) => score(f, course, phase, "deadline"));
        if (course === "open") await run(course + "-" + phase + "-close", (f) => score(f, course, phase, "close"));
      }
  },
  async progress() {
    for (const phase of [...phases, "skipped", "failed"]) await run("pass-" + phase, (f) => pass(f, phase));
    for (const phase of ["read", "write", "update"]) await run("roman-" + phase, (f) => roman(f, phase));
    await run("overtime", erase);
  },
  async room() {
    for (const phase of phases) await run("creation-" + phase, (f) => creation(f, phase));
    await run("directory", directory);
    await run("clipboard", clipboard);
  },
  async account() {
    await run("account", registration, testMail);
    await run("reset", resetRequest);
    await run("missing-link", missingLink);
    for (const phase of phases) await run("deletion-" + phase, (f) => deletion(f, phase));
  },
  async settings() {
    await run("csv", importCsv);
    for (const phase of phases) await run("basic-" + phase, (f) => settings(f, phase));
    await run("key", keyReload);
    await run("notification", notification);
  },
  async sound() {
    for (const kind of ["trial", "training", "open"])
      for (const failure of ["normal", "read", "write"]) {
        await run(kind + "-" + failure, (f) => sound(f, kind, failure));
      }
  },
};

const selected = process.argv.slice(2);
if (!selected.every((key) => Object.hasOwn(groups, key)))
  throw new Error("Choose from " + Object.keys(groups).join(", "));
for (const key of selected.length ? selected : Object.keys(groups)) {
  try {
    await groups[key]();
  } catch (error) {
    // A Playwright exception may include form data or headers. Keep only our location.
    const location = error.stack?.match(/observe-error-messages\.mjs:\d+:\d+/)?.[0];
    console.error("Observation stopped", key, error.name, location ?? "");
    process.exitCode = 1;
    break;
  }
}
