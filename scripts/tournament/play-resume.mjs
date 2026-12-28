// One browser and three disposable API peers per round. Stop before the
// scoring deadline. The full-duration scoring tests are run separately.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { matchBrowser } from "../live-browser.mjs";
import { apply, fixture, visitPrivatePage } from "../check-tournament-helpers.mjs";

const login = (p, actor, url) => p.context().addCookies([{
  name:"dakenbu_session", value:actor.token, url, httpOnly:true, sameSite:"Lax",
}]);
const button = (p,name) => p.getByRole("button",{name,exact:true});

// The player's already authenticated socket must not be replaced by a
// single failed session poll. Only the management connection may reconnect.
async function interrupted(page,guide,prompt) {
  let reconnects=0;
  const watch=event=>{
    if (!event.url().endsWith("/api/tournaments/live")) return;
    const cmd=event.postDataJSON();
    if ((cmd.action==="ticket" && cmd.role==="player") || cmd.action==="return") reconnects++;
  };
  page.on("request",watch);
  await page.route("**/api/auth/tournament-session",route=>route.fulfill({status:503,json:{error:"unavailable"}}),{times:1});
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  const notice=page.getByText(/ログイン状態を再確認しています/);
  await notice.waitFor();
  assert.equal(await button(page,"大会を削除").count(),0);
  assert.equal(await button(page,"中止して閉室").count(),0);
  assert.equal(await page.getByText("試合一覧",{exact:true}).count(),0);
  assert.ok(await guide.isVisible());
  await page.keyboard.type(prompt[1]);
  assert.ok(await guide.locator("span").first().textContent()===prompt.slice(0,2));
  await notice.waitFor({state:"detached"});
  await page.getByText("選手席",{exact:true}).waitFor();
  assert.ok(await guide.locator("span").first().textContent()===prompt.slice(0,2));
  assert.equal(reconnects,0);
  page.off("request",watch);
}

for (const webkit of [false,true]) test("打鍵中の再認証と席だけの復帰 "+(webkit?"WebKit":"Chrome"),async t=>{
  const f = await fixture();
  t.after(()=>f.dispose());
  const owner=await f.account();
  const player=await f.account();
  const plan=await f.plan(owner,{loginRequired:true});
  const {auth,socket}=await f.open(owner,plan);
  const invite=socket.view.invite;
  const others=[];
  for (const n of [1,2,3]) others.push(await apply(f,await f.account(),invite,n));
  const browser=await matchBrowser(f.origin,webkit);
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(9000);
  let errors=0, proofs=0;
  const history=[];
  page.on("pageerror",()=>{errors++});
  page.on("request",req=>{
    if (!req.url().endsWith("/api/tournaments/live")) return;
    const data=req.postDataJSON();
    history.push(data.action);
    if (data.action==="return" && data.inputProof) proofs++;
  });
  t.after(()=>{if(!t.passed) console.log("最後の操作",history.slice(-15),"画面例外",errors)});
  await login(page,player,f.origin);
  await visitPrivatePage(page,f.origin+"/tournaments/join#"+invite);
  await page.getByRole("checkbox",{name:/記録の保存/}).check();
  await page.locator('[name="name"]').fill("冬の選手");
  await page.locator('[name="team"]').selectOption("blue");
  await button(page,"参加を申し込む").click();
  const {revision}=await socket.wait(view=>view.roster.length===4 && view.roster.every(p=>p.connected),"roster");
  await f.live(owner,{...auth,action:"confirm",revision});
  for (const {actor,seat} of others) await f.live(actor,{...seat,action:"confirm",revision,inputProof:randomUUID()});
  await button(page,"名簿を確認して準備OK").click();
  await socket.wait(view=>view.canStart,"ready");
  await f.live(owner,{...auth,action:"start",revision,operationId:randomUUID()});
  await page.locator(".live-stage .start-countdown").waitFor();
  const guide=page.locator(".live-stage .tracking-wider");
  assert.equal(await guide.count(),0);
  assert.equal(await page.locator(".live-stage .room-word").count(),0);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem("dakenbu_tournament_seat").includes("inputProof")),false);
  await guide.waitFor();
  const prompt=await guide.textContent();
  assert.ok(prompt?.length>3);
  await page.keyboard.type(prompt[0]);
  const done=guide.locator("span").first();
  assert.ok(await done.textContent()===prompt[0]);
  await interrupted(page,guide,prompt);
  await button(page,"ログアウト").click();
  await button(page,"ログインを確認する").waitFor();
  assert.equal(await guide.count(),0);
  assert.equal(await page.getByText(/冬の選手/).count(),0);
  await page.keyboard.type(prompt[2]);
  await login(page,await f.account(player.id),f.origin);
  await button(page,"ログインを確認する").click();
  await guide.waitFor();
  assert.ok(await done.textContent()===prompt.slice(0,2));
  assert.equal(proofs,1);
  await page.keyboard.type(prompt[2]);
  assert.ok(await done.textContent()===prompt.slice(0,3));
  await page.reload();
  await page.getByText(/この画面では打鍵を再開できません/).waitFor();
  assert.equal(proofs,1);
  assert.equal(await guide.count(),0);
  assert.equal(await page.locator(".live-stage input").count(),0);
  await f.live(owner,{...auth,action:"close",phase:"playing",operationId:randomUUID()},"closed");
  await page.getByText(/ルームは閉じました/).waitFor();
  assert.equal((await f.manage(owner,plan.id)).matches[0].outcome,"cancelled");
  assert.equal(errors,0);
});

for (const webkit of [false,true]) test("兼任の競技中に認証照会だけが失敗 "+(webkit?"WebKit":"Chrome"),async t=>{
  const f=await fixture();
  t.after(()=>f.dispose());
  const owner=await f.account();
  const plan=await f.plan(owner);
  const {socket}=await f.open(owner,plan);
  const others=[];
  for(const n of [1,2,3]) others.push(await apply(f,null,socket.view.invite,n));
  const browser=await matchBrowser(f.origin,webkit);
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(9000);
  page.on("dialog",dialog=>dialog.accept());
  let errors=0;
  page.on("pageerror",()=>{errors++});
  await login(page,owner,f.origin);
  await page.goto(f.origin+"/dashboard/tournaments/"+plan.id);
  await button(page,"進行を引き取る").click();
  await button(page,"自分も打つ").click();
  await page.getByRole("checkbox",{name:/記録の保存/}).check();
  await page.locator('[name="name"]').fill("冬の選手");
  await page.locator('[name="team"]').selectOption("blue");
  await button(page,"参加を申し込む").click();
  const {revision}=await others[0].socket.wait(v=>v.roster.length===4 && v.roster.every(p=>p.connected),"roster");
  for(const {actor,seat} of others) await f.live(actor,{...seat,action:"confirm",revision,inputProof:randomUUID()});
  await button(page,"運営者として名簿を確認").click();
  await button(page,"名簿を確認して準備OK").click();
  await button(page,"試合を始める").click();
  const guide=page.locator(".live-stage .tracking-wider");
  await guide.waitFor();
  const prompt=await guide.textContent();
  assert.ok(prompt?.length>3);
  await page.keyboard.type(prompt[0]);
  await interrupted(page,guide,prompt);
  await page.getByText("この画面で進行中",{exact:true}).waitFor();
  assert.equal((await f.manage(owner,plan.id)).matches[0].controlGeneration,2);
  await button(page,"中止して閉室").click();
  await page.getByText("閉室しました。",{exact:true}).waitFor();
  assert.equal((await f.manage(owner,plan.id)).matches[0].outcome,"cancelled");
  assert.equal(errors,0);
});
