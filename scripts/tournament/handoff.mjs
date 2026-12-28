// Hold the real combined player's successful HTTP reply while a second
// terminal takes over direction. Deliver only one notification path before
// the original player is connected. Never print either terminal's proofs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { fixture, apply, director, scope } from "../check-tournament-helpers.mjs";
import { matchBrowser } from "../live-browser.mjs";

const by=(page,name)=>page.getByRole("button",{name,exact:true});
const line=(page,name)=>page.getByText(name,{exact:true});
const login=(page,who,url)=>page.context().addCookies([{
  name:"dakenbu_session",value:who.token,url,httpOnly:true,sameSite:"Lax",
}]);

for(const webkit of [false,true]) for(const management of [false,true]) for(const storage of [false,true]){
  const title=["兼任申込の応答保留中の引継ぎ",webkit?"WebKit":"Chrome",management?"管理照会が先":"WebSocketが先",
    storage?"保存可":"保存不可"].join(" ");
  test(title,{timeout:25000},async t=>{
    const f=await fixture();
    let browser;
    t.after(async()=>{
      try { await browser?.close(); }
      finally { await f.dispose(); }
    });
    browser=await matchBrowser(f.origin,webkit);
    const owner=await f.account(), other=await f.account(owner.id);
    const plan=await f.plan(owner);
    const url=f.origin+"/dashboard/tournaments/"+plan.id;
    const first=await browser.newPage(), second=await browser.newPage();
    first.setDefaultTimeout(7000);
    second.setDefaultTimeout(7000);
    await login(first,owner,f.origin);
    await login(second,other,f.origin);
    if(!storage) await first.addInitScript(()=>{
      Object.defineProperty(window,"sessionStorage",{
        get(){throw new DOMException("Blocked","SecurityError");},
      });
    });

    let original, seatNumber, errors=0, exact=true, replaced=false, latest;
    const events=[];
    const delivered=Promise.withResolvers();
    const release=Promise.withResolvers();
    const accepted=Promise.withResolvers();
    first.on("pageerror",()=>{errors++});
    second.on("pageerror",()=>{errors++});
    await first.routeWebSocket("**/api/tournaments/live/*/socket",client=>{
      const server=client.connectToServer();
      server.onMessage(data=>{
        const frame=JSON.parse(data);
        if (frame.type==="replaced") {
          replaced=true;
          if(management) return;
          events.push("socket");
        }
        client.send(data);
      });
      // Keep the old browser's socket open until it learns about
      // replacement from the management read in this ordering.
      if(management) server.onClose(()=>{});
    });
    await first.route(f.origin+"/api/tournaments/"+plan.id,async route=>{
      // Use the same isolated Worker and signed-in account as this tab.
      // Keep delayed responses out of the test runner's HTTP log.
      const body=await f.api(owner,"/"+plan.id);
      if (body.tournament?.matches[0]?.controlGeneration===2) {
        if (!management) await release.promise;
        events.push("management");
      }
      await route.fulfill({json:body}).catch(()=>{});
    });
    await first.route(f.origin+"/api/tournaments/live",async route=>{
      const body=route.request().postDataJSON();
      const action=body.action;
      if(action==="apply"){
        events.push(action);
        original=body;
        const result=await f.live(owner,body,"seated");
        seatNumber=result.seatNumber;
        accepted.resolve(result.status);
        await release.promise;
        // A successful client abort may have discarded the held response.
        await route.fulfill({json:result}).catch(()=>{});
        delivered.resolve();
        return;
      }
      if(action==="apply-status"){
        events.push(action);
        exact &&= ["operationId","returnProof","screenProof","receipt","generation","matchId","tournamentId"]
          .every(key=>body[key]===original[key]) && !("name" in body || "passcode" in body);
      }
      if(action==="ticket" && body.role==="player"){
        events.push("player");
        exact &&= body.seatNumber===seatNumber && body.returnProof===original.returnProof &&
          body.screenProof===original.screenProof;
      }
      if(action==="return") events.push("return");
      return route.continue();
    });
    second.on("websocket",ws=>ws.on("framereceived",({payload})=>{
      const message=JSON.parse(payload);
      if(message.type==="state" && message.view.role==="director") latest=message.view;
    }));

    try{
      await first.goto(url);
      await by(first,"開室する").click();
      await by(first,"確認して開室").click();
      await by(first,"自分も打つ").click();
      await first.getByRole("checkbox",{name:/記録の保存/}).check();
      await first.locator('[name="name"]').fill("春の選手");
      await first.locator('[name="team"]').selectOption("white");
      await by(first,"参加を申し込む").click();
      assert.equal(await accepted.promise,"seated");
      await by(first,"春の選手の申込を取り消す").waitFor();
      const saved=await first.evaluate(id=>{
        try { return !!sessionStorage.getItem("dakenbu_tournament_seat:"+id); }
        catch { return false; }
      },plan.id);
      assert.equal(saved,storage);
      await second.goto(url);
      await by(second,"進行を引き取る").click();
      await line(second,"この画面で進行中").waitFor();
      if(management) await first.evaluate(()=>window.dispatchEvent(new Event("focus")));
      await line(first,"別の画面が進行を引き取りました。").waitFor();
      await line(first,"選手席").waitFor();
      await line(second,"確認待ち").waitFor();
      assert.ok(replaced && exact);
      assert.deepEqual(events,["apply",management?"management":"socket","apply-status","player"]);
      assert.equal(latest.roster.length,1);
      assert.equal(latest.roster[0].seatNumber,seatNumber);
      assert.ok(latest.roster[0].organizer && latest.roster[0].connected);
      assert.equal(await by(first,"中止して閉室").count(),0);
      assert.equal(await line(second,"選手席").count(),0);
      assert.equal(await by(second,"自分も打つ").count(),0);
      release.resolve();
      await delivered.promise;
      const read=first.waitForResponse(f.origin+"/api/tournaments/"+plan.id);
      await by(first,"最新の状態を読み直す").click();
      await read;
      await line(first,"選手席").waitFor();
      assert.equal(events.filter(e=>e==="player").length,1);
      assert.equal(errors,0);
    } finally {
      release.resolve();
      await first.unrouteAll({behavior:"wait"});
    }
  });
}

for (const webkit of [false,true]) test("兼任申込保留中の閉室と大会削除 "+(webkit?"WebKit":"Chrome"),{timeout:45000},async t=>{
  const f=await fixture();
  let browser;
  t.after(async()=>{
    try { await browser?.close(); }
    finally { await f.dispose(); }
  });
  browser=await matchBrowser(f.origin,webkit);
  for(const deleting of [false,true]){
    const owner=await f.account();
    const plan=await f.plan(owner);
    const page=await browser.newPage();
    page.setDefaultTimeout(7500);
    await login(page,owner,f.origin);
    page.on("dialog",dialog=>dialog.accept());
    const saved=()=>page.evaluate(id=>!!sessionStorage.getItem("dakenbu_tournament_seat:"+id),plan.id);
    const live=f.origin+"/api/tournaments/live";
    let applications=0;
    const tickets=[];
    page.on("request",request=>{
      if(request.url()!==live || request.method()!=="POST") return;
      const {action,role}=request.postDataJSON();
      if(action==="apply") applications++;
      if(action==="ticket" && role==="player") tickets.push(request);
    });
    if(deleting) await page.routeWebSocket("**/api/tournaments/live/*/socket",client=>{
      // Make the delete acknowledgement the only way to learn about closure.
      const server=client.connectToServer();
      server.onMessage(data=>{if(JSON.parse(data).type!=="closed") client.send(data);});
      server.onClose(()=>{});
    });
    await page.goto(f.origin+"/dashboard/tournaments/"+plan.id);
    await by(page,"開室する").click();
    await by(page,"確認して開室").click();
    await by(page,"自分も打つ").click();
    await page.getByRole("checkbox",{name:/記録の保存/}).check();
    await page.locator('[name="name"]').fill("夏の選手");
    await page.locator('[name="team"]').selectOption("blue");
    // Hold only the application. The request listener stays through page close.
    const held=Promise.withResolvers();
    await page.route(live,held.resolve,{times:1});
    await by(page,"参加を申し込む").click();
    const route=await held.promise;
    const request=route.request();
    const body=request.postDataJSON();
    assert.equal(body.action,"apply");
    const result=await f.live(owner,body,"seated");
    try {
      await by(page,"夏の選手の申込を取り消す").waitFor();
      assert.ok(await saved());
      if(deleting){
        await by(page,"大会を削除").click();
        await by(page,"確認して大会を削除").click();
        await page.waitForURL(f.origin+"/dashboard/tournaments");
      }else{
        await by(page,"中止して閉室").click();
        await line(page,"閉室しました。").waitFor();
      }
      assert.equal(await saved(),false);
    } finally {
      await route.fulfill({json:result}).catch(()=>assert.ok(request.failure(),"cancelled application"));
    }
    const response=await request.response();
    if(response) {
      assert.equal(response.status(),200);
      await response.finished();
    } else assert.ok(request.failure());
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await saved(),false);
    assert.equal(await line(page,"選手席").count(),0);
    // WebKit routes local requests. Wait for response headers or cancellation
    // before closing the page, even if the client never reads a ticket body.
    await Promise.all(tickets.map(ticket=>ticket.response()));
    await page.close();
    assert.equal(applications,1);
    assert.equal(tickets.length,0,deleting?"player ticket after deletion":"player ticket after closure");
  }
});

for (const webkit of [false,true]) test("兼任申込の認証照会が復旧した後に拒否理由を表示 "+(webkit?"WebKit":"Chrome"),{timeout:30000},async t=>{
  const f=await fixture();
  t.after(()=>f.dispose());
  const browser=await matchBrowser(f.origin,webkit);
  t.after(()=>browser.close());
  const owner=await f.account();
  const plan=await f.plan(owner,{passcodeRequired:true});
  const page=await browser.newPage();
  page.setDefaultTimeout(8000);
  await login(page,owner,f.origin);
  const phrase=crypto.randomUUID().slice(0,8);
  let outage=false, applications=0;
  const release=Promise.withResolvers();
  const denied=Promise.withResolvers();
  await page.route(f.origin+"/api/auth/tournament-session",route=>
    outage?route.fulfill({status:503,body:""}):route.continue());
  await page.route(f.origin+"/api/tournaments/live",async route=>{
    const cmd=route.request().postDataJSON();
    if (cmd.action!=="apply" || ++applications>1) return route.continue();
    const result=await f.live(owner,cmd,"denied");
    denied.resolve(result.reason);
    await release.promise;
    await route.fulfill({json:result});
  });
  const submit=async passcode=>{
    await by(page,"自分も打つ").click();
    await page.getByRole("checkbox",{name:/記録の保存/}).check();
    await page.locator('[name="name"]').fill("春の選手");
    await page.locator('[name="team"]').selectOption("white");
    await page.locator('[name="passcode"]').fill(passcode);
    await by(page,"参加を申し込む").click();
  };
  try {
    await page.goto(f.origin+"/dashboard/tournaments/"+plan.id);
    await by(page,"開室する").click();
    await page.locator('[name="passcode"]').fill(phrase);
    await by(page,"確認して開室").click();
    await submit("x"+phrase);
    assert.equal(await denied.promise,"wrong-passcode");
    outage=true;
    await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
    await line(page,"ログインを確認できません。").waitFor();
    outage=false;
    await by(page,"もう一度確認").click();
    await line(page,"この画面で進行中").waitFor();
    release.resolve();
    await by(page,"自分も打つ").waitFor();
    const reason=line(page,"合言葉が違います。確認してもう一度入力してください。");
    assert.equal(await reason.count(),1,"refusal after reconnect");
    await submit(phrase);
    await line(page,"選手席").waitFor();
    assert.equal(await reason.count(),0);
    assert.equal(applications,2);
  } finally { release.resolve(); }
});

// After a takeover the original tab has only a player socket. A confirmed
// close on the management channel must also invalidate that player's input.
for(const webkit of [false,true]) test("進行を渡した選手が管理照会で閉室を知る "+(webkit?"WebKit":"Chrome"),async t=>{
  const f=await fixture();
  let browser;
  t.after(async()=>{
    try { await browser?.close(); }
    finally { await f.dispose(); }
  });
  const owner=await f.account();
  const other=await f.account(owner.id);
  const plan=await f.plan(owner,{count:2});
  const {auth,socket}=await f.open(owner,plan);
  const peers=[];
  for(const n of [1,2,3]) peers.push(await apply(f,null,socket.view.invite,n));
  browser=await matchBrowser(f.origin,webkit);
  const page=await browser.newPage();
  page.setDefaultTimeout(12000);
  await login(page,owner,f.origin);
  let hold=false,player,oldState,sent=0;
  await page.routeWebSocket("**/api/tournaments/live/*/socket",client=>{
    const server=client.connectToServer();
    server.onMessage(data=>{
      const frame=JSON.parse(data);
      if(hold && client===player) return;
      if(frame.view?.role==="player"){
        player=client;
        oldState=data;
      }
      client.send(data);
    });
    server.onClose(()=>{ if(client!==player || !hold) void client.close(); });
  });
  const url=f.origin+"/api/tournaments/"+plan.id;
  page.on("request",request=>{
    if(request.url()===f.origin+"/api/tournaments/live" &&
      ["scores","withdraw"].includes(request.postDataJSON()?.action)) sent++;
  });
  await page.goto(f.origin+"/dashboard/tournaments/"+plan.id);
  await by(page,"進行を引き取る").click();
  await by(page,"自分も打つ").click();
  await page.getByRole("checkbox",{name:/記録の保存/}).check();
  await page.locator('[name="name"]').fill("春の選手");
  await page.locator('[name="team"]').selectOption("blue");
  await by(page,"参加を申し込む").click();
  const {revision}=await peers[0].socket.wait(v=>v.roster.length===4 && v.roster.every(p=>p.connected),"complete");
  for(const {seat} of peers) await f.live(null,{...seat,action:"confirm",revision,inputProof:randomUUID()});
  await by(page,"運営者として名簿を確認").click();
  await by(page,"名簿を確認して準備OK").click();
  await by(page,"試合を始める").click();
  await page.locator(".live-stage .tracking-wider").first().waitFor();
  const controlProof=randomUUID();
  const moved=await f.live(other,{...scope(auth),action:"takeover",controlGeneration:2,
    operationId:randomUUID(),controlProof},"opened");
  const control=director(moved,controlProof);
  await f.connect(other,control);
  await line(page,"別の画面が進行を引き取りました。").waitFor({state:"attached"});
  const saved=()=>page.evaluate(id=>!!sessionStorage.getItem("dakenbu_tournament_seat:"+id),plan.id);
  assert.equal(await saved(),true);
  assert.ok(player && oldState && await page.locator(".live-stage").count()===1);
  hold=true;
  await f.live(other,{...control,phase:"playing",action:"close",operationId:randomUUID()},"closed");
  const read=page.waitForResponse(async response=>response.url()===url && response.status()===200 &&
    (await response.json()).tournament.matches[0].status==="closed");
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await read;
  await page.locator(".live-stage").waitFor({state:"detached",timeout:2500});
  assert.equal(await line(page,"選手席").count(),0);
  assert.equal(await saved(),false);
  // A late frame on the previous socket must not resurrect the match.
  try { player.send(oldState); } catch { /* already disconnected */ }
  await page.keyboard.press("Escape");
  await by(page,"開室する").click();
  await by(page,"確認して開室").click();
  await line(page,"この画面で進行中").waitFor();
  assert.equal(await page.locator(".live-stage").count(),0);
  assert.equal(await saved(),false);
  assert.equal(sent,0);
});
