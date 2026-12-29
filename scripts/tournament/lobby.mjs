// Run from a fresh local build. Only the disposable Miniflare worker is
// reachable. Never print invitation URLs, auth cookies, messages or scores.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { matchBrowser } from "../live-browser.mjs";
import { fixture, visitPrivatePage } from "../check-tournament-helpers.mjs";
import { tournamentExample, matchExample } from "../../src/shared/tournament/examples.ts";

const button = (page, name) => page.getByRole("button", { name, exact:true });
const line = (page, text) => page.getByText(text, {exact:true});
const action = (page, name) => button(page,name).click();
const login = (page, actor, origin) => page.context().addCookies([{
  name:"dakenbu_session",value:actor.token,url:origin,httpOnly:true,sameSite:"Lax",
}]);
const screenshot = async (page,name) => {
  if (process.env.TOURNAMENT_PREVIEW === "1") await page.screenshot({
    path:".preview-"+name+".png",fullPage:true,mask:[page.locator('input[readonly], input[name="passcode"]')],
  });
};
const fit = async page => {
  for (const scale of [100,200]) {
    assert.ok(await page.evaluate(size=>{
      document.documentElement.style.fontSize=size+"%";
      return document.documentElement.scrollWidth <= innerWidth;
    },scale),"horizontal overflow "+scale+"%");
  }
  await page.evaluate(()=>document.documentElement.style.fontSize="");
};

async function signup(page,name,team,passcode) {
  await line(page,"大会記録あり").waitFor();
  await page.getByText(/削除のご相談は運営者/).waitFor();
  assert.ok(await button(page,"参加を申し込む").isDisabled());
  assert.ok(await page.locator('[name="name"]').isDisabled());
  await page.getByRole("checkbox",{name:/記録の保存/}).check();
  await page.locator('[name="name"]').fill(name);
  await page.locator('[name="team"]').selectOption(team);
  await page.locator('[name="affiliation"]').fill("所属申告"+name);
  if (passcode) await page.locator('[name="passcode"]').fill(passcode);
  await action(page,"参加を申し込む");
}

for (const webkit of [false,true]) test("大会の受付と進行 "+(webkit ? "WebKit" : "Chrome"),async t=>{
  const f = await fixture();
  t.after(()=>f.dispose());
  const browser = await matchBrowser(f.origin, webkit);
  t.after(()=>browser.close());
  const owner = await f.account();
  await f.allowOrganizer(owner);
  const list = f.origin+"/dashboard/tournaments";
  const phrase = randomUUID().slice(0,8);
  let invite;
  let violations = 0;
  let failures = 0;
  let erased = false;
  const requests = [];
  const create = async (actor, narrow=false) => {
    const p = await browser.newPage({viewport:{width:narrow?320:1024,height:820}});
    p.setDefaultTimeout(8500);
    if (actor) await login(p,actor,f.origin);
    p.on("pageerror",()=>{failures++});
    p.on("request",req=>{
      const url = new URL(req.url());
      if (!url.pathname.startsWith("/api/")) return;
      if (invite && (url.href.includes(invite) || (req.headers().referer??"").includes(invite))) violations++;
      if (url.pathname !== "/api/tournaments/live") return;
      const data=req.postDataJSON();
      requests.push(data.action);
      if (req.method()!=="POST" || url.search || !!req.headers().referer) violations++;
    });
    p.on("response",res=>{
      if (res.status()<400 || !res.url().startsWith(f.origin+"/api/")) return;
      const action=res.request().postDataJSON()?.action;
      if (action==="apply" && res.status()<500) return; // The deliberate wrong passcode is checked below.
      if (erased && res.status()===404 && res.request().method()==="GET" &&
        /^\/api\/tournaments\/[a-f0-9-]+$/.test(new URL(res.url()).pathname)) {
        console.log("別端末で削除後に詳細を読み直したため 404");
        return;
      }
      console.log("HTTP",res.status(),action ?? res.request().method());
      failures++;
    });
    p.on("websocket",socket=>{
      socket.on("framereceived",({payload})=>{
        const message=JSON.parse(payload);
        if (message.type!=="state") return;
        const v=message.view;
        if(v.role==="director" && v.invite) invite=v.invite;
        if(v.role==="player" && (v.invite || v.roster.some(row=>row.affiliation))) violations++;
      });
    });
    p.on("dialog",dialog=>void dialog.accept());
    return p;
  };
  const host=await create(owner);
  t.after(async()=>{
    if (!t.passed) console.log("最後の操作",requests.slice(-12),"画面例外",failures);
  });
  await host.goto(f.origin+"/dashboard");
  await host.getByRole("link",{name:"大会一覧へ"}).click();
  await action(host,"大会を作る");
  await host.locator('[name="name"]').fill(tournamentExample.name);
  await host.locator('[name="organizerName"]').fill(tournamentExample.organizerName);
  assert.equal(await host.locator('[name="participation"]').inputValue(),"guest");
  await host.locator('[type="datetime-local"]').fill("2099-02-01T13:05");
  await host.getByText(/予定日時より先に/).waitFor();
  await host.locator('[type="datetime-local"]').fill("");
  await action(host,"下書きを作成");
  await host.waitForURL(/\/dashboard\/tournaments\/[\da-f-]+$/);
  const url=host.url();
  const id=url.split("/").at(-1);
  await action(host,"大会の設定を編集");
  await host.locator('[name="name"]').fill("秋の交流戦");
  await action(host,"設定を保存");
  await line(host,"秋の交流戦").waitFor();
  for(const name of [matchExample.name,"第2試合"]) {
    await action(host,"試合を追加");
    await host.locator('[name="name"]').fill(name);
    await host.locator('[type="number"]').fill("60");
    await host.locator('[name="passcodeRequired"]').check();
    await action(host,"試合を保存");
    await host.getByRole("heading",{name:new RegExp(name+"$")}).waitFor();
  }
  await button(host,"下へ").first().click();
  await host.getByRole("heading",{name:/1.*第2試合/}).waitFor();
  await button(host,"編集").first().click();
  assert.equal(await host.locator('[type="number"]').inputValue(),"60");
  await host.locator('[name="name"]').fill("開幕戦");
  await action(host,"試合の変更を保存");
  await host.getByRole("heading",{name:/1.*開幕戦/}).waitFor();
  await button(host,"試合を削除").last().click();
  await action(host.getByRole("group",{name:"試合削除の確認"}),"削除を確定");
  await host.getByRole("heading",{name:/第1試合/}).waitFor({state:"detached"});
  await action(host,"開室する");
  await host.locator('[name="passcode"]').fill(phrase);
  await line(host,"新規開室").waitFor();
  await action(host,"確認して開室");
  await line(host,"この画面で進行中").waitFor();
  assert.ok(invite);
  const join=f.origin+"/tournaments/join#"+invite;
  const start = await f.manage(owner,id);
  assert.equal(start.status,"active");
  assert.equal(start.matches.length,1);
  assert.equal(await button(host,"開室する").count(),0);
  assert.equal(await button(host,"全体練習に切り替える").count(),0);
  await action(host,"自分も打つ");
  await signup(host,"雄大","blue",phrase);
  await line(host,"選手席").waitFor();
  const guest=await create(undefined,true);
  await visitPrivatePage(guest,join);
  await line(guest,"大会記録あり").waitFor();
  assert.ok(!guest.url().includes("#"));
  await fit(guest);
  await screenshot(guest,"notice");
  await signup(guest,"茜","white","wrong");
  await guest.getByText(/合言葉が違います/).waitFor();
  await guest.locator('[name="passcode"]').fill(phrase);
  await action(guest,"参加を申し込む");
  await line(guest,"選手席").waitFor();
  await guest.reload();
  await line(guest,"選手席").waitFor();
  await fit(guest);
  const extra=[];
  for (const [name, team] of [["楓","blue"],["若葉","white"]]) {
    const page=await create();
    extra.push(page);
    await visitPrivatePage(page,join);
    await signup(page,name,team,phrase);
    await line(page,"選手席").waitFor();
  }
  await action(host,"運営者として名簿を確認");
  for (const p of [host,guest,...extra]) await action(p,"名簿を確認して準備OK");
  await line(host,"全員の準備が整いました。").waitFor();
  await screenshot(host,"dual");
  assert.equal(await guest.getByText(/所属申告/).count(),0);
  const second=await create(await f.account(owner.id));
  await second.goto(url);
  await action(second,"進行を引き取る");
  await line(second,"この画面で進行中").waitFor();
  await line(host,"この画面で進行中").waitFor({state:"detached"});
  await line(host,"選手席").waitFor();
  assert.equal(await line(second,"選手席").count(),0);
  assert.equal(await button(second,"自分も打つ").count(),0);
  assert.equal(await button(host,"中止して閉室").count(),0);
  await action(second,"雄大の申込を取り消す");
  await line(host,"選手席").waitFor({state:"detached"});
  await action(second,"中止して閉室");
  await line(second,"閉室しました。").waitFor();
  await guest.getByText(/ルームは閉じました/).waitFor();
  assert.equal(await guest.evaluate(()=>sessionStorage.getItem("dakenbu_tournament_seat")),null);
  const after=await f.manage(owner,id);
  assert.equal(after.matches[0].outcome,"cancelled");
  await action(second,"再試合を追加");
  await second.getByRole("heading",{name:/開幕戦（再試合）/}).waitFor();
  const added=await f.manage(owner,id);
  assert.equal(added.matches.length,2);
  const [original,copy]=added.matches;
  assert.notEqual(copy.id,original.id);
  for(const field of ["config","passcodeRequired","packId"]) assert.deepEqual(copy[field],original[field]);
  for(const field of ["outcome","result","publishedAt","openedAt","generation"]) assert.equal(copy[field],null);
  await action(second,"大会を終了");
  await second.getByText(/未開室の試合1件/).waitFor();
  await action(second,"確認して大会を終了");
  await line(second,"未開催").waitFor();
  for(const label of ["試合を追加","開室する","再試合を追加","大会を終了"]) assert.equal(await button(second,label).count(),0);
  assert.equal((await f.manage(owner,id)).status,"ended");
  await action(second,"大会を削除");
  erased=true;
  await action(second,"確認して大会を削除");
  await second.waitForURL(list);
  await host.bringToFront();
  await line(host,"この大会の閲覧は終了しました。").waitFor();
  assert.equal((await f.manage(owner)).tournaments.length,0);
  assert.equal(violations,0);
  assert.equal(failures,0);
});
