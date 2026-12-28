// Drop one server time reply for the last player only. All control and player
// requests, clocks, start times, prompts and keystrokes use the local build.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { fixture, apply, visitPrivatePage } from "../check-tournament-helpers.mjs";
import { matchBrowser } from "../live-browser.mjs";

const prepare="名簿を確認して準備OK";
const by=(p,name)=>p.getByRole("button",{name,exact:true});

async function press(page,label){
  await page.waitForFunction(label=>[...document.querySelectorAll("button")].some(
    button=>button.textContent.trim()===label && !button.disabled
  ),label,{polling:10});
  await by(page,label).press("Enter");
}

async function watch(page,drop){
  const stats={pongs:{player:0,director:0},accepted:0,atReady:-1,atStart:-1,connected:0,start:0,channels:0,errors:0};
  page.on("pageerror",()=>{stats.errors++});
  page.on("request",req=>{
    if(!req.url().endsWith("/api/tournaments/live")) return;
    const command=req.postDataJSON();
    if(command.action==="confirm" && command.role==="player") stats.atReady=stats.accepted;
  });
  await page.routeWebSocket("**/api/tournaments/live/*/socket",client=>{
    const server=client.connectToServer();
    let role;
    server.onMessage(data=>{
      const frame=JSON.parse(data);
      if(frame.type==="state"){
        role=frame.view.role;
        if(role==="player" && !stats.connected) stats.connected=performance.now();
        if(role==="player" && frame.view.phase==="playing" && !stats.start){
          stats.start=performance.now();
          stats.atStart=stats.accepted;
        }
      }
      if(frame.type==="pong"){
        stats.pongs[role]++;
        if(role==="player"){
          if(drop && stats.pongs.player===1) return;
          stats.accepted++;
        }
      }
      client.send(data);
    });
    stats.channels++;
  });
  return stats;
}

async function enter(page,name,team){
  await page.getByRole("checkbox",{name:/記録の保存/}).check();
  await page.locator('[name="name"]').fill(name);
  await page.locator('[name="team"]').selectOption(team);
  await by(page,"参加を申し込む").click();
}

for(const webkit of [false,true]) for(const combined of [false,true]){
  test(["最後の選手の初回pong欠落",webkit?"WebKit":"Chrome",combined?"兼任":"別タブ"].join(" "),async t=>{
    const f=await fixture();
    let browser;
    t.after(async()=>{
      try {await browser?.close();}
      finally {await f.dispose();}
    });
    const owner=await f.account();
    const plan=await f.plan(owner);
    const {auth,socket}=await f.open(owner,plan);
    const invite=socket.view.invite;
    const peers=[];
    for(const n of (combined?[1,2,3]:[1,2])) peers.push(await apply(f,null,invite,n));
    browser=await matchBrowser(f.origin,webkit);
    const page=await browser.newPage();
    page.context().setDefaultTimeout(8500);
    page.on("dialog",dialog=>dialog.accept());
    const stats=await watch(page,true);
    await page.addInitScript(label=>{
      const states=window.prepareDisabled=[];
      new MutationObserver(()=>{
        const button=[...document.querySelectorAll("button")].find(b=>b.textContent.trim()===label);
        if(button && button.disabled!==states.at(-1)) states.push(button.disabled);
      }).observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:["disabled"]});
    },prepare);
    let partner, other;
    if(combined){
      await page.context().addCookies([{
        name:"dakenbu_session",value:owner.token,url:f.origin,httpOnly:true,sameSite:"Lax",
      }]);
      await page.goto(f.origin+"/dashboard/tournaments/"+plan.id);
      await by(page,"進行を引き取る").click();
      await by(page,"自分も打つ").click();
    }else{
      await visitPrivatePage(page,f.origin+"/tournaments/join#"+invite);
      const opened=page.context().waitForEvent("page");
      await page.evaluate(()=>{window.open("/tournaments/join","_blank","noopener,noreferrer");});
      partner=await opened;
      other=await watch(partner,false);
      await visitPrivatePage(partner,f.origin+"/tournaments/join#"+invite);
      await enter(partner,"春","white");
      await partner.getByText("選手席",{exact:true}).waitFor();
      await page.bringToFront();
    }
    await enter(page,"冬","blue");
    const {revision}=await peers[0].socket.wait(v=>v.roster.length===4 && v.roster.every(p=>p.connected),"roster");
    await Promise.all([
      ...peers.map(({actor,seat})=>f.live(actor,{...seat,action:"confirm",revision,inputProof:randomUUID()})),
      combined?press(page,"運営者として名簿を確認"):f.live(owner,{...auth,action:"confirm",revision}),
      partner?press(partner,prepare):undefined,
    ]);
    await press(page,prepare);
    if(combined) await press(page,"試合を始める");
    else {
      await socket.wait(v=>v.canStart,"ready");
      await f.live(owner,{...auth,action:"start",revision,operationId:randomUUID()});
    }
    const guide=page.locator(".live-stage .tracking-wider");
    const missed=page.getByText(/開始の合図に間に合いません/);
    await guide.or(missed).first().waitFor();
    const active=await guide.isVisible();
    const elapsed=Math.round(stats.start-stats.connected);
    console.log("準備時の計測回数",stats.atReady,"接続から開始合図まで",elapsed,"ms","初題",active);
    assert.ok(active,"missed the first prompt");
    const prompt=await guide.textContent();
    await page.keyboard.type(prompt[0]);
    assert.ok(await guide.locator("span").first().textContent()===prompt[0]);
    assert.deepEqual(await page.evaluate(()=>window.prepareDisabled.slice(0,2)),[true,false]);
    assert.equal(stats.atReady,3);
    assert.equal(stats.atStart,3);
    assert.ok(elapsed>0 && elapsed<1000,"the startup signal must arrive in the first second");
    assert.equal(stats.channels,combined?2:1);
    assert.equal(stats.errors,0);
    if(combined){
      assert.ok(stats.pongs.director>=3);
      await by(page,"中止して閉室").click();
    }else{
      assert.equal(other.atReady,3);
      assert.equal(other.channels,1);
      assert.equal(other.errors,0);
      await f.live(owner,{...auth,action:"close",phase:"playing",operationId:randomUUID()},"closed");
    }
  });
}
