// A single outage covers the start acknowledgement and the director's
// socket. HTTP recovers before tickets. Only the exact operation can be
// queried, and the browser must never ask to take over its own room.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { matchBrowser } from "../live-browser.mjs";
import { fixture, apply } from "../check-tournament-helpers.mjs";

for (const webkit of [false,true]) test("進行の再接続より先に届く開始照会 "+(webkit?"WebKit":"Chrome"),async t=>{
  const f=await fixture();
  t.after(()=>f.dispose());
  const browser=await matchBrowser(f.origin,webkit);
  t.after(()=>browser.close());
  const owner=await f.account();
  const event=await f.plan(owner);
  const page=await browser.newPage();
  page.setDefaultTimeout(25000);
  await page.context().addCookies([{name:"dakenbu_session",value:owner.token,url:f.origin,httpOnly:true,sameSite:"Lax"}]);
  const button=name=>page.getByRole("button",{name,exact:true});
  let blocked=false, invite, operation, starts=0, transfers=0, tickets=0;
  const answers=[];
  await page.routeWebSocket("**/api/tournaments/live/*/socket",client=>{
    const server=client.connectToServer();
    client.onMessage(data=>{ if(!blocked) server.send(data); });
    server.onMessage(data=>{
      const frame=JSON.parse(data);
      if(frame.view?.invite) invite=frame.view.invite;
      if(!blocked) client.send(data);
    });
  });
  await page.route(f.origin+"/api/tournaments/live",async route=>{
    const command=route.request().postDataJSON();
    if(command.action==="start"){
      starts++;
      operation=command.operationId;
      blocked=true;
      await f.live(owner,command,"ok");
      // No pongs or tickets for longer than the ten-second silence limit.
      await delay(11000);
      return route.fulfill({status:503,body:""});
    }
    if(command.action==="ticket"){
      if(blocked) return route.fulfill({status:503,body:""});
      tickets++;
    }
    if(command.action==="takeover") transfers++;
    if(command.action==="operation-status"){
      assert.ok(command.operationId===operation && command.operation==="start");
      const answer=await f.live(owner,command,["ok","pending","denied"]);
      answers.push(answer.status);
      blocked=false;
      return route.fulfill({json:answer});
    }
    return route.continue();
  });
  await page.goto(f.origin+"/dashboard/tournaments/"+event.id);
  await button("開室する").click();
  await button("確認して開室").click();
  await button("自分も打つ").waitFor();
  const players=[];
  for(let i=0;i<4;i++) players.push(await apply(f,null,invite,i));
  const {revision}=await players[0].socket.wait(v=>v.roster.length===4 && v.roster.every(p=>p.connected),"full roster");
  for(const {seat} of players) await f.live(null,{...seat,action:"confirm",revision,inputProof:randomUUID()});
  await button("運営者として名簿を確認").click();
  await button("試合を始める").click();
  await page.getByText(/競技中です。|別の画面が進行を引き取りました。/).first().waitFor();
  assert.equal(answers[0],"pending");
  for(let n=0;n<60 && answers.at(-1)==="pending";n++) await delay(100);
  assert.equal(answers.at(-1),"ok");
  await button("中止して閉室").waitFor();
  assert.equal(starts,1);
  assert.equal(transfers,0);
  assert.ok(tickets>=2);
  const match=(await f.manage(owner,event.id)).matches[0];
  assert.equal(match.controlGeneration,1);
  assert.equal(match.phase,"playing");
});

for (const [step,expected] of [
  ["self","login-required"],["info","login-required"],["apply","login-required"],
  ["apply","replaced"],["info","closed"],
]) for (const webkit of [false,true]) test(
  ["進行操作の応答が失効通知よりも早い場合",webkit?"WebKit":"Chrome",step,expected].join(" "),async t=>{
  const f=await fixture();
  t.after(()=>f.dispose());
  const browser=await matchBrowser(f.origin,webkit);
  const owner=await f.account();
  const event=await f.plan(owner);
  const page=await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.context().addCookies([{name:"dakenbu_session",value:owner.token,url:f.origin,httpOnly:true,sameSite:"Lax"}]);
  const button=name=>page.getByRole("button",{name,exact:true});
  let blocked=false,reason;
  // Hold a periodic refresh, too. It could otherwise independently hide
  // the director before the action's HTTP result was handled.
  const refresh=Promise.withResolvers();
  t.after(async ()=>{
    refresh.resolve();
    try {await page.unrouteAll({behavior:"wait"});}
    finally {await browser.close();}
  });
  await page.route(f.origin+"/api/tournaments/"+event.id,async route=>{
    if(blocked && route.request().method()==="GET") await refresh.promise;
    return route.continue();
  });
  // The HTTP response arrives before either the revocation or a close frame.
  await page.routeWebSocket("**/api/tournaments/live/*/socket",client=>{
    const server=client.connectToServer();
    client.onMessage(data=>{ if(!blocked) server.send(data); });
    server.onMessage(data=>{ if(!blocked) client.send(data); });
    server.onClose(()=>{ if(!blocked) void client.close(); });
  });
  await page.route(f.origin+"/api/tournaments/live",async route=>{
    const cmd=route.request().postDataJSON();
    if(cmd.action!==step) return route.continue();
    blocked=true;
    let actor=owner;
    if(expected==="closed"){
      await f.manage(owner,event.id,{op:"delete",confirmed:true});
    }else if(expected==="replaced"){
      await f.live(await f.account(owner.id),{action:"takeover",tournamentId:event.id,matchId:cmd.matchId,
        generation:cmd.generation,controlGeneration:1,operationId:randomUUID(),controlProof:randomUUID()},"opened");
    }else if(step==="self"){
      await f.api(owner,"/api/auth/logout",{});
    }else{
      await page.context().clearCookies();
      actor=null;
    }
    const reply=await f.live(actor,cmd,expected==="closed"?"closed":"denied");
    reason=reply.reason??reply.status;
    return route.fulfill({status:reply.status==="closed"?200:403,json:reply});
  });
  await page.goto(f.origin+"/dashboard/tournaments/"+event.id);
  await button("開室する").click();
  await button("確認して開室").click();
  await button("自分も打つ").click();
  if(step==="apply"){
    await page.getByRole("checkbox",{name:/記録の保存/}).check();
    await page.locator('[name="name"]').fill("運営選手");
    await page.locator('[name="team"]').selectOption("white");
    await button("参加を申し込む").click();
  }
  const current=page.getByText("この画面で進行中",{exact:true});
  await current.waitFor({state:"detached",timeout:3500});
  assert.equal(reason,expected);
  assert.equal(await button("招待リンクをコピー").count(),0);
  const moved=page.getByText("別の画面が進行を引き取りました。",{exact:true});
  if(expected==="replaced") await moved.waitFor({timeout:3500});
  else assert.equal(await moved.count(),0);
  if(expected==="login-required") {
    await page.getByText("大会を運営するにはログインが必要です。",{exact:true}).waitFor({timeout:3500});
  }
  assert.ok(await page.evaluate(id=>!sessionStorage.getItem("dakenbu_tournament_seat:"+id),event.id));
});
