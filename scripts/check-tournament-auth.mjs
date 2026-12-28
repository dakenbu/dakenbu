// Local only. Stub the delivery and OAuth provider, keeping application
// authentication, cookies, callback checks and database transactions intact.
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { launchLiveChrome } from "./live-browser.mjs";
import { fixture, visitPrivatePage } from "./check-tournament-helpers.mjs";

const moduleWrapper = `
  import app from "./worker.js";
  export * from "./worker.js";
  globalThis.fetch = async (url, options) => {
    if (url === "https://oauth2.googleapis.com/token" && options.body.get("code") === "fixture") {
      return Response.json({ access_token: "fixture" });
    }
    if (url === "https://www.googleapis.com/oauth2/v3/userinfo" && options.headers.Authorization === "Bearer fixture") {
      return Response.json({ sub: "fixture", email: "google@example.invalid", name: "青葉選手", email_verified: true });
    }
    throw new Error("Unexpected outbound traffic");
  };
  export default {
    fetch(request, env, ctx) {
      const origin = new URL(request.url).origin;
      if (!origin.startsWith("http://127.0.0.1:")) return new Response(null,{status:403});
      return app.fetch(request, {
        ...env, APP_URL: origin, GOOGLE_CLIENT_ID: "fixture", GOOGLE_CLIENT_SECRET: "fixture",
        EMAIL: { async send(message) {
          const url = message.text.split("\\n").find(line => line.startsWith(origin + "/verify-email?token="));
          if(!url) throw new Error("Missing verification");
          await env.DB.prepare("INSERT INTO mailbox VALUES(?)").bind(url).run();
          return {messageId:"fixture"};
        } }
      },ctx);
    }
  };
`;

const f = await fixture(moduleWrapper);
let browser;
try {
  const { db, origin } = f;
  await db.prepare("CREATE TABLE mailbox (url TEXT NOT NULL)").run();
  browser = await launchLiveChrome(origin);
  const owner = await f.account();
  const tour = await f.plan(owner,{loginRequired:true});
  const {socket} = await f.open(owner,tour);
  const invite = socket.view.invite;
  const password = randomUUID();
  const email = "play@example.invalid";
  for (const mode of ["register","password","google"]) {
    const context = await browser.newContext();
    context.setDefaultTimeout(10000);
    let external = [], credentials = new Set([invite]), leak = false, exchange = null, count = 0;
    const page = await context.newPage();
    context.on("request",req=>{
      if (req.url().includes(invite) || req.headers().referer?.includes(invite)) leak = true;
      if (new URL(req.url()).origin !== origin) external.push(JSON.stringify([req.url(),req.headers(),req.postData()]));
      if (req.url() === origin + "/api/tournaments/live") {
        const body = req.postDataJSON();
        for(const v of [body.operationId,body.screenProof,body.exchange]) if(v) credentials.add(v);
      }
      if (req.url() === origin + "/api/tournaments/live" && req.postDataJSON().action === "exchange") {
        count++;
        exchange = req.postDataJSON();
      }
    });
    await context.route("https://accounts.google.com/**", route=>{
      const params = new URL(route.request().url()).searchParams;
      const url = new URL(params.get("redirect_uri"));
      assert.equal(url.href,origin + "/api/auth/google/callback");
      url.searchParams.set("code","fixture");
      url.searchParams.set("state",params.get("state"));
      return route.fulfill({ status:302, headers:{ location:url.href } });
    });
    await visitPrivatePage(page,origin+"/tournaments/join#"+invite);
    const opened = context.waitForEvent("page");
    await page.getByRole("link",{name:"別のタブでログイン"}).click();
    const tab = await opened;
    await tab.waitForURL(origin+"/login?next=tournament");
    assert.equal(page.url(),origin+"/tournaments/join");
    assert.equal(await tab.evaluate(()=>!!window.opener),false);
    if (mode === "google") {
      await tab.locator('a[href="/api/auth/google"]').click();
    } else {
      if (mode === "register") {
        await tab.locator("button[aria-pressed]").first().click();
        await tab.locator('[name="name"]').fill("打鍵選手");
      }
      await tab.locator('[name="username"]').fill(email);
      await tab.locator('[name="password"]').fill(password);
      const sent = tab.waitForResponse(r=>r.url().endsWith("/api/auth/"+(mode==="register"?"register":"login")));
      await tab.locator('form button[type="submit"]').click();
      assert.ok((await sent).ok());
      if (mode === "register") {
        const verify = await db.prepare("SELECT url FROM mailbox").first("url");
        assert.ok(verify.startsWith(origin+"/verify-email?token="));
        assert.ok(!verify.includes(invite));
        await visitPrivatePage(tab,verify);
        await tab.locator('[name="password"]').fill(password);
        await tab.locator('form button[type="submit"]').click();
      }
    }
    await tab.waitForURL(origin+"/dashboard");
    assert.equal(count,0);
    await page.getByRole("button",{name:"ログインを確認する"}).click();
    await page.getByText("大会記録あり",{exact:true}).waitFor();
    assert.equal(count,1);
    assert.equal(leak,false);
    for(const item of external) for(const v of credentials) assert.ok(!item.includes(v));
    console.log(mode,"checked external requests",external.length);
    const other = await tab.evaluate(()=>JSON.stringify([history.state, localStorage,sessionStorage]));
    for (const secret of [exchange.exchange,exchange.screenProof,invite]) assert.ok(!other.includes(secret));
    const repeat = await context.request.post(origin+"/api/tournaments/live",{data:exchange,headers:{Origin:origin}});
    assert.equal((await repeat.json()).status,"denied");
    await page.reload();
    await page.getByText(/招待リンクをもう一度/).waitFor();
    await context.close();
    console.log("verified",mode);
  }
} finally {
  await browser?.close();
  await f.dispose();
}
