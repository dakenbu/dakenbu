// Use signed, short-lived accounts from the isolated fixture. All requests
// reach the actual local Worker. Mutate only selected replies after success.
import assert from "node:assert/strict";
import { test } from "node:test";
import { matchBrowser } from "../live-browser.mjs";
import { fixture, readLocalResponse, visitPrivatePage } from "../check-tournament-helpers.mjs";

const by = (p, name) => p.getByRole("button", {name,exact:true});
const visible = (p, text) => p.getByText(text,{exact:true}).waitFor();
const login = (p, actor, url) => p.context().addCookies([{
  name:"dakenbu_session", value:actor.token, url, httpOnly:true, sameSite:"Lax",
}]);

async function lose(page, actions) {
  const missed = new Set(actions);
  const sent = [];
  await page.route("**/api/tournaments/live", async route => {
    const {action} = route.request().postDataJSON();
    sent.push(action);
    if (!missed.has(action)) return route.continue();
    const response = await readLocalResponse(route);
    if (response.status() !== 200) return route.fulfill({response});
    missed.delete(action);
    await route.fulfill({status:200, contentType:"application/json", body:"{"});
  });
  return () => {
    assert.equal(missed.size,0);
    for(const action of actions) {
      const status = action === "close" ? "operation-status" : action+"-status";
      assert.equal(sent.filter(x=>x===action).length,1,action+" duplicate");
      assert.ok(sent.includes(status),action+" recovery");
    }
  };
}

for (const webkit of [false,true]) test("大会・応答消失とアカウント変更 "+(webkit?"WebKit":"Chrome"),async t=>{
  const f = await fixture();
  t.after(()=>f.dispose());
  const browser = await matchBrowser(f.origin,webkit);
  t.after(()=>browser.close());
  const owner = await f.account();
  const player = await f.account();
  const plan = await f.plan(owner,{loginRequired:true});
  const detail = f.origin+"/dashboard/tournaments/"+plan.id;
  let errors=0;
  let invite;
  let rosterSize=0;
  const history=[];
  const openTab=async actor=>{
    const p=await browser.newPage();
    p.setDefaultTimeout(10000);
    if(actor) await login(p,actor,f.origin);
    p.on("pageerror",()=>{errors++});
    p.on("request",request=>{
      if (request.url()===f.origin+"/api/tournaments/live") history.push(request.postDataJSON().action);
    });
    p.on("websocket",socket=>socket.on("framereceived",({payload})=>{
      const message=JSON.parse(payload);
      if(message.type==="state" && message.view.role==="director"){
        invite=message.view.invite;
        rosterSize=Math.max(rosterSize,message.view.roster.length);
      }
    }));
    return p;
  };
  t.after(()=>{if(!t.passed) console.log("直近の操作",history.slice(-14),"ブラウザ例外",errors)});
  const host=await openTab(owner);
  const hostCheck=await lose(host,["open"]);
  await host.goto(detail);
  await by(host,"開室する").click();
  await by(host,"確認して開室").click();
  await visible(host,"この画面で進行中");
  hostCheck();
  const invitation=f.origin+"/tournaments/join#"+invite;
  const guest=await openTab();
  const guestCheck=await lose(guest,["exchange","apply","return"]);
  await visitPrivatePage(guest,invitation);
  const confirm=by(guest,"ログインを確認する");
  await confirm.waitFor();
  await login(guest,player,f.origin);
  await confirm.click();
  await by(guest,"受付状況を確認する").click();
  await visible(guest,"大会記録あり");
  await guest.getByRole("checkbox",{name:/記録の保存/}).check();
  await guest.locator('[name="name"]').fill("冬の選手");
  await guest.locator('[name="team"]').selectOption("white");
  await by(guest,"参加を申し込む").click();
  await visible(guest,"選手席");
  await by(guest,"ログアウト").click();
  await confirm.waitFor();
  assert.equal(await guest.getByText(/冬の選手/).count(),0);
  assert.equal(await guest.evaluate(()=>location.pathname),"/tournaments/join");
  assert.ok(await guest.evaluate(()=>!!sessionStorage.getItem("dakenbu_tournament_seat")));
  await login(guest,await f.account(player.id),f.origin);
  await confirm.click();
  await visible(guest,"選手席");
  guestCheck();
  assert.equal(rosterSize,1);
  await guest.context().clearCookies();
  await login(guest,await f.account(),f.origin);
  await guest.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await guest.getByText(/アカウントが変わりました/).waitFor();
  assert.equal(await guest.getByText(/冬の選手/).count(),0);
  assert.equal(await guest.evaluate(()=>sessionStorage.getItem("dakenbu_tournament_seat")),null);

  const second=await openTab(await f.account(owner.id));
  const secondCheck=await lose(second,["takeover"]);
  await second.goto(detail);
  await by(second,"進行を引き取る").click();
  await visible(second,"この画面で進行中");
  secondCheck();
  await by(host,"進行を引き取る").waitFor();
  assert.equal(await by(host,"招待リンクをコピー").count(),0);
  await by(second,"大会を削除").click();
  await by(second,"確認して大会を削除").click();
  await second.waitForURL(f.origin+"/dashboard/tournaments");
  const stale=await openTab();
  await visitPrivatePage(stale,invitation);
  await stale.getByText(/招待リンクをもう一度/).waitFor();
  assert.equal(errors,0);
});

// The actual director connection has to be closed and then authenticated
// again. Only the single failed session response is synthetic.
for (const webkit of [false,true]) test("進行中の認証照会の単一障害とセッション交代 "+(webkit?"WebKit":"Chrome"),async t=>{
  const f=await fixture();
  t.after(()=>f.dispose());
  const browser=await matchBrowser(f.origin,webkit);
  t.after(()=>browser.close());
  const actor=await f.account();
  const plan=await f.plan(actor);
  const page=await browser.newPage();
  page.setDefaultTimeout(10000);
  await login(page,actor,f.origin);
  let fail=false, failures=0, takeovers=0, errors=0;
  const tickets=[];
  page.on("pageerror",()=>{errors++});
  page.on("request",request=>{
    if (request.url()!==f.origin+"/api/tournaments/live") return;
    const cmd=request.postDataJSON();
    if (cmd.action==="ticket" && cmd.role==="director") tickets.push(cmd.controlProof);
    if (cmd.action==="takeover") takeovers++;
  });
  await page.route("**/api/auth/tournament-session",async route=>{
    if (!fail) return route.continue();
    fail=false;
    failures++;
    await route.fulfill({status:503,json:{error:"unavailable"}});
  });
  const retry=by(page,"もう一度確認");
  const focus=()=>page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  const interruption=async fromManagement=>{
    fail=true;
    if (fromManagement) await by(page,"最新の状態を読み直す").click();
    else await focus();
    await retry.waitFor();
    for(const value of ["この画面で進行中","出場名簿","大会の削除","試合一覧",plan.name]){
      assert.equal(await page.getByText(value,{exact:true}).count(),0);
    }
    for(const name of ["進行を引き取る","自分も打つ","中止して閉室","招待リンクをコピー","大会を削除"]){
      assert.equal(await by(page,name).count(),0);
    }
  };
  await page.goto(f.origin+"/dashboard/tournaments/"+plan.id);
  await by(page,"開室する").click();
  await by(page,"確認して開室").click();
  await visible(page,"この画面で進行中");
  await interruption(false);
  await retry.click();
  await visible(page,"この画面で進行中");
  await interruption(true);
  await retry.click();
  await visible(page,"この画面で進行中");
  assert.ok(tickets.length>=3 && tickets.every(value=>value===tickets[0]));
  assert.equal(takeovers,0);
  assert.equal((await f.manage(actor,plan.id)).matches[0].controlGeneration,1);

  // The same user's new login must not inherit the previous login's proof.
  const issued=tickets.length;
  await interruption(false);
  await login(page,await f.account(actor.id),f.origin);
  await retry.click();
  await by(page,"進行を引き取る").waitFor();
  assert.equal(tickets.length,issued);
  await by(page,"進行を引き取る").click();
  await visible(page,"この画面で進行中");
  assert.ok(tickets.at(-1)!==tickets[0]);
  assert.equal(takeovers,1);
  await by(page,"ログアウト").click();
  await visible(page,"大会を運営するにはログインが必要です。");
  const loggedOut=tickets.length;
  await login(page,actor,f.origin);
  await by(page,"ログインを確認する").click();
  await by(page,"進行を引き取る").waitFor();
  assert.equal(tickets.length,loggedOut);
  await by(page,"進行を引き取る").click();
  await visible(page,"この画面で進行中");

  // A different account during the outage sees no tournament, even if
  // the original cookie is later restored in this very same tab.
  const beforeSwitch=tickets.length;
  await interruption(false);
  const unrelated=await f.account();
  // This tests ownership even when the other account may host its own events.
  await f.allowOrganizer(unrelated);
  await login(page,unrelated,f.origin);
  await retry.click();
  await visible(page,"この大会の閲覧は終了しました。");
  assert.equal(await by(page,"招待リンクをコピー").count(),0);
  await login(page,actor,f.origin);
  await focus();
  await by(page,"進行を引き取る").waitFor();
  assert.equal(tickets.length,beforeSwitch);
  assert.equal(failures,4);
  assert.equal(errors,0);
});

for (const webkit of [false,true]) test("募集の切断席と未着の復帰照会 "+(webkit?"WebKit":"Chrome"),async t=>{
  const f=await fixture();
  t.after(()=>f.dispose());
  const browser=await matchBrowser(f.origin,webkit);
  t.after(()=>browser.close());
  const owner=await f.account();
  const player=await f.account();
  const plan=await f.plan(owner,{loginRequired:true});
  const {socket}=await f.open(owner,plan);
  const page=await browser.newPage();
  page.setDefaultTimeout(8500);
  await login(page,player,f.origin);
  const calls=[];
  const checks=[];
  let errors=0;
  page.on("pageerror",()=>{errors++});
  await page.route("**/api/tournaments/live",async route=>{
    const cmd=route.request().postDataJSON();
    if (cmd.action==="return") {
      calls.push(cmd);
      // The request never reached the room. A real status check must
      // fence the undelivered rotation before a fresh operation is issued.
      if (calls.length===1) return route.fulfill({status:429,body:"Busy"});
    }
    if (cmd.action==="return-status") checks.push(cmd);
    return route.continue();
  });
  await visitPrivatePage(page,f.origin+"/tournaments/join#"+socket.view.invite);
  await page.getByRole("checkbox",{name:/記録の保存/}).check();
  await page.locator('[name="name"]').fill("雪");
  await page.locator('[name="team"]').selectOption("blue");
  await by(page,"参加を申し込む").click();
  await visible(page,"選手席");
  const seat=await socket.wait(v=>v.roster[0]?.connected,"first admission");
  const untilDisconnected=async()=>{
    await by(page,"ログアウト").click();
    await page.getByText(/募集中は切断から10秒/).waitFor();
    await socket.wait(v=>v.roster.length===1 && !v.roster[0].connected,"disconnected");
  };
  const signIn=async()=>{
    await login(page,await f.account(player.id),f.origin);
    await by(page,"ログインを確認する").click();
  };
  await untilDisconnected();
  await signIn();
  await visible(page,"選手席");
  const restored=await socket.wait(v=>v.roster[0]?.connected,"recovered within ten seconds");
  assert.equal(restored.roster[0].seatNumber,seat.roster[0].seatNumber);
  assert.equal(calls.length,2);
  assert.ok(checks.length>=1 && checks.every(cmd=>cmd.operationId===calls[0].operationId));
  assert.ok(calls[1].operationId!==calls[0].operationId && calls[1].returnProof===calls[0].returnProof);
  await untilDisconnected();
  await socket.wait(v=>v.roster.length===0,"released after ten seconds",16000);
  await signIn();
  await page.getByText(/招待リンクからもう一度申し込んでください/).waitFor();
  assert.equal(await page.evaluate(()=>sessionStorage.getItem("dakenbu_tournament_seat")),null);
  assert.equal(await page.getByText("選手席",{exact:true}).count(),0);
  assert.equal(errors,0);
});
