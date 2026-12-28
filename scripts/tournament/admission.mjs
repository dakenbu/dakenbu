// Real tabs in one isolated browser context, and only the local Worker.
// Test accounts, passwords and invitations must never appear in output.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { hashPassword } from "../../src/worker/lib/crypto.ts";
import { getWebhookEncryptionKey } from "../../src/worker/lib/env.ts";
import { fixture, visitPrivatePage } from "../check-tournament-helpers.mjs";
import { matchBrowser } from "../live-browser.mjs";

const button=(p,name)=>p.getByRole("button",{name,exact:true});
const label=(p,name)=>p.getByText(name,{exact:true});
const consent=p=>p.getByRole("checkbox",{name:/記録の保存/});
const guestName=p=>p.locator('[name="name"]');

async function setup(t,webkit){
  const f=await fixture();
  t.after(()=>f.dispose());
  const browser=await matchBrowser(f.origin,webkit);
  t.after(()=>browser.close());
  const open=async (actor,loginRequired,director)=>{
    const owner=director ?? await f.account();
    const plan=await f.plan(owner,{loginRequired});
    const {socket}=await f.open(owner,plan);
    const page=await browser.newPage();
    page.context().setDefaultTimeout(7500);
    await page.context().addCookies([{
      name:"dakenbu_session",value:actor.token,url:f.origin,httpOnly:true,sameSite:"Lax",
    }]);
    await visitPrivatePage(page,f.origin+"/tournaments/join#"+socket.view.invite);
    return {page,socket};
  };
  return {f,open,browser};
}

async function fill(page) {
  await label(page,"大会記録あり").waitFor();
  await consent(page).check();
  await guestName(page).fill("春の選手");
  await page.locator('[name="team"]').selectOption("white");
  await page.locator('[name="affiliation"]').fill("桜組");
}

async function seated(page,socket,loginRequired) {
  await button(page,"参加を申し込む").click();
  await label(page,"選手席").waitFor();
  const {roster}=await socket.wait(v=>v.roster[0]?.connected,"connected player");
  assert.equal(roster[0].affiliation,"桜組");
  assert.equal(roster[0].team,"white");
  const required=await page.evaluate(()=>JSON.parse(sessionStorage.getItem("dakenbu_tournament_seat")).loginRequired);
  assert.equal(required,loginRequired);
}

for (const webkit of [false,true]) test("別タブでログアウトしてもゲスト受付を維持 "+(webkit?"WebKit":"Chrome"),async t=>{
  const {f,open}=await setup(t,webkit);
  for(const loginRequired of [false,true]) {
    const {page,socket}=await open(await f.account(),loginRequired);
    await fill(page);
    await button(page,"ログアウト").waitFor();
    const other=page.context().waitForEvent("page");
    await page.evaluate(()=>{window.open("/dashboard","_blank","noopener,noreferrer");});
    const tab=await other;
    await button(tab,"ログアウト").click();
    await button(page,"ログアウト").waitFor({state:"detached"});
    await page.bringToFront();
    if(loginRequired) {
      await page.getByText(/招待リンクをもう一度開いてください/).waitFor();
      assert.equal(await button(page,"参加を申し込む").count(),0);
      assert.equal(socket.view.roster.length,0);
    } else {
      assert.ok(await consent(page).isChecked());
      assert.equal(await guestName(page).inputValue(),"春の選手");
      assert.equal(await page.locator('[name="team"]').inputValue(),"white");
      await seated(page,socket,false);
    }
    await tab.close();
  }
});

for (const webkit of [false,true]) test("失効・退会済みCookieで招待を開き別タブで再ログイン "+(webkit?"WebKit":"Chrome"),async t=>{
  const {f,open}=await setup(t,webkit);
  for(const removed of [false,true]){
    const stale=await f.account();
    // Discard the response cookie exactly as if logout's response was lost.
    if(removed) await f.api(stale,"/api/auth/account",{},200,"DELETE");
    else await f.api(stale,"/api/auth/logout",{});
    const account=removed ? await f.account() : stale;
    const password=randomUUID();
    const hash=await hashPassword(password,getWebhookEncryptionKey({APP_URL:f.origin}));
    await f.db.prepare("UPDATE users SET password_hash=?1 WHERE id=?2").bind(hash,account.id).run();

    const {page,socket}=await open(stale,true);
    const check=button(page,"ログインを確認する");
    await check.click();
    await label(page,"まだログインを確認できません。").waitFor();
    assert.equal(await consent(page).count(),0);
    assert.equal(await button(page,"ログアウト").count(),0);
    assert.ok(page.url()===f.origin+"/tournaments/join");
    const popup=page.context().waitForEvent("page");
    await page.getByRole("link",{name:"別のタブでログイン",exact:true}).click();
    const tab=await popup;
    await tab.locator("#auth-email").fill(account.id+"@example.invalid");
    assert.ok(tab.url()===f.origin+"/login?next=tournament");
    assert.equal(await tab.evaluate(()=>window.opener===null && document.referrer===""),true);
    await tab.locator("#auth-password").fill(password);
    await button(tab.locator("form"),"ログイン").click();
    await tab.waitForURL(f.origin+"/dashboard");
    await tab.close();
    await page.bringToFront();
    await check.click();
    await fill(page);
    await seated(page,socket,true);
  }
});

for (const webkit of [false,true]) test("運営者のログアウト応答を失った端末からゲスト参加 "+(webkit?"WebKit":"Chrome"),async t=>{
  const {f,open}=await setup(t,webkit);
  const director=await f.account();
  const shared=await f.account(director.id);
  const {page,socket}=await open(shared,false,director);
  await page.getByText(/運営者は進行画面/).waitFor();
  assert.equal(await consent(page).count(),0);
  // Only this login retires. The shared browser never receives Set-Cookie.
  await f.api(shared,"/api/auth/logout",{});
  assert.equal((await f.api(shared,"/api/auth/me")).user,null);
  assert.equal((await f.api(shared,"/api/auth/tournament-session")).userId,null);
  await page.goto("about:blank");
  const invite=page.waitForResponse(response=>
    response.url()===f.origin+"/api/tournaments/live" && response.request().postDataJSON()?.action==="invite");
  await visitPrivatePage(page,f.origin+"/tournaments/join#"+socket.view.invite);
  const reply=await (await invite).json();
  assert.equal(reply.reason ?? reply.status,"admitted");
  await fill(page);
  assert.equal(await button(page,"ログアウト").count(),0);
  await seated(page,socket,false);
  assert.equal(socket.view.roster[0].organizer,false);
});

// Default tests inject the exact expired response without waiting five
// minutes. TOURNAMENT_REAL_TTL=1 repeats the same HTTP request across the
// real receipt deadline. Each role uses a different local room and login.
const realDeadline=process.env.TOURNAMENT_REAL_TTL==="1";
for (const webkit of [false,true]) test("申込が受付期限をまたいで再送されたときの照会 "+(webkit?"WebKit":"Chrome"),
  {timeout:realDeadline?350000:45000},async t=>{
    const {f,open,browser}=await setup(t,webkit);
    await Promise.all(["guest","required","self"].map(async role=>{
      const actor=await f.account();
      const dual=role==="self";
      let page;
      if (dual) {
        const plan=await f.plan(actor);
        page=await browser.newPage();
        page.setDefaultTimeout(10000);
        await page.context().addCookies([{
          name:"dakenbu_session",value:actor.token,url:f.origin,httpOnly:true,sameSite:"Lax",
        }]);
        await page.goto(f.origin+"/dashboard/tournaments/"+plan.id);
        await button(page,"開室する").click();
        await button(page,"確認して開室").click();
        await button(page,"自分も打つ").click();
      } else {
        ({page}=await open(actor,role==="required"));
      }
      await label(page,"大会記録あり").waitFor();
      const since=Date.now();
      let apply, accepted, queries=0, requests=0, tickets=0;
      await page.route(f.origin+"/api/tournaments/live",async route=>{
        const cmd=route.request().postDataJSON();
        if (cmd.action==="apply") {
          requests++;
          apply=cmd;
          accepted=await f.live(actor,cmd,"seated");
          if (realDeadline) await delay(Math.max(0,since+301000-Date.now()));
          const replay=await f.live(actor,cmd,"denied");
          assert.equal(replay.reason,realDeadline?"expired":"consumed");
          return route.fulfill({status:409,json:{status:"denied",reason:"expired"}});
        }
        if (cmd.action==="apply-status") {
          queries++;
          assert.ok(["operationId","receipt","tournamentId","matchId","screenProof","generation","returnProof"]
            .every(k=>cmd[k]===apply[k]));
          assert.ok(!("passcode" in cmd || "name" in cmd));
        }
        if (cmd.action==="ticket" && cmd.role==="player") {
          tickets++;
          assert.ok(cmd.seatNumber===accepted.seatNumber && cmd.returnProof===apply.returnProof);
        }
        return route.continue();
      });
      await fill(page);
      if (realDeadline) await delay(Math.max(0,since+296000-Date.now()));
      await button(page,"参加を申し込む").click();
      const seat=label(page,"選手席");
      await seat.or(page.getByText(/期限が過ぎました/)).waitFor();
      assert.equal(await seat.count(),1,role);
      assert.equal(requests,1);
      assert.equal(queries,1);
      assert.equal(tickets,1);
      assert.equal(accepted.loginRequired,role!=="guest");
      await page.close();
    }));
  });

for (const webkit of [false,true]) test("申込の再送が回数制限にかかったときの成立・未成立 "+(webkit?"WebKit":"Chrome"),async t=>{
  const {f,open}=await setup(t,webkit);
  await Promise.all([true,false].map(async committed=>{
    const actor=await f.account();
    const {page,socket}=await open(actor,true);
    let original,accepted,requests=0,queries=0,tickets=0;
    await page.route(f.origin+"/api/tournaments/live",async route=>{
      const cmd=route.request().postDataJSON();
      if(cmd.action==="apply"){
        requests++;
        original=cmd;
        // Either the first request or a transparent replay hit the limit.
        if(committed) accepted=await f.live(actor,cmd,"seated");
        return route.fulfill({status:429,body:""});
      }
      if(cmd.action==="apply-status"){
        queries++;
        assert.ok(["operationId","returnProof","screenProof","receipt"].every(k=>cmd[k]===original[k]));
        assert.ok(!("name" in cmd || "affiliation" in cmd || "passcode" in cmd));
        if(queries===1) return route.fulfill({status:429,body:""});
      }
      if(cmd.action==="ticket" && cmd.role==="player"){
        tickets++;
        assert.ok(committed && cmd.seatNumber===accepted.seatNumber && cmd.returnProof===original.returnProof);
      }
      return route.continue();
    });
    await fill(page);
    await button(page,"参加を申し込む").click();
    const result=committed?label(page,"選手席"):page.getByText(/招待リンクをもう一度開いてください/);
    const stopped=page.getByText(/操作が集中しています/);
    await result.or(stopped).waitFor();
    assert.equal(await result.count(),1);
    assert.equal(requests,1);
    assert.equal(queries,2);
    if(committed){
      await socket.wait(v=>v.roster.length===1 && v.roster[0].connected,"original seat");
      assert.equal(tickets,1);
    }else{
      assert.match(await result.innerText(),/申込の回数/);
      const late=await f.live(actor,original,"denied");
      assert.equal(late.reason,"expired");
      assert.equal(tickets,0);
      assert.equal(socket.view.roster.length,0);
      assert.ok(await page.evaluate(()=>!sessionStorage.getItem("dakenbu_tournament_seat")));
    }
    await page.close();
  }));
});
