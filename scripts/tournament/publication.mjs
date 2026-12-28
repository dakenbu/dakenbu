// Use the real organizer UI and local management API. Inject only the
// room's states and choices to cover rare, short publication failures.
import assert from "node:assert/strict";
import { test } from "node:test";
import { matchBrowser } from "../live-browser.mjs";
import { fixture } from "../check-tournament-helpers.mjs";
import { resultExample } from "../../src/shared/tournament/examples.ts";

const button = (page,name) => page.getByRole("button",{name,exact:true});
const line = (page,text) => page.getByText(text,{exact:true});
const fit = async (page,where) => {
  for(const scale of [100,200]) {
    const overflow=await page.evaluate(scale=>{
      document.documentElement.style.fontSize=scale+"%";
      return document.documentElement.scrollWidth - innerWidth;
    },scale);
    if(overflow) console.log(await page.evaluate(()=>[...document.querySelectorAll("main *")].filter(el=>el.getBoundingClientRect().right>innerWidth+1).map(el=>[el.tagName,el.getAttribute("name"),Math.ceil(el.getBoundingClientRect().right)]).slice(0,10)));
    assert.equal(overflow,0,where+" "+scale+"%");
  }
  await page.evaluate(()=>document.documentElement.style.fontSize="");
};
const screenshot = async (page,name) => {
  if(process.env.TOURNAMENT_PREVIEW==="1") await page.screenshot({path:".preview-"+name+".png",fullPage:true,
    mask:[page.locator('input[readonly],input[name="passcode"]')]});
};

async function publication(t,webkit,closeOnRetry=false) {
  const f = await fixture();
  let browser;
  t.after(async()=>{
    try { await browser?.close(); }
    finally { await f.dispose(); }
  });
  browser = await matchBrowser(f.origin,webkit);
  const owner=await f.account();
  const plan=await f.plan(owner,{count:2,passcodeRequired:true});
  const page=await browser.newPage({viewport:{width:320,height:760},hasTouch:true});
  await page.context().addCookies([{name:"dakenbu_session",value:owner.token,url:f.origin,httpOnly:true,sameSite:"Lax"}]);
  let errors=0, sendState, scripted=false, ignored, confirmed=0, releaseStatus;
  const history=[];
  page.setDefaultTimeout(8000);
  page.on("pageerror",()=>{errors++});
  page.on("dialog",async dialog=>{
    if(dialog.message().includes("成績は残りません")) confirmed++;
    await dialog.accept();
  });
  await page.routeWebSocket("**/api/tournaments/live/*/socket",client=>{
    const server=client.connectToServer();
    server.onMessage(data=>{
      const packet=JSON.parse(data);
      if (packet.type!=="state") return client.send(data);
      // Let the real director and player join before injecting publication states.
      if(scripted) return;
      if(packet.view.role==="director") {
        let sequence=packet.sequence;
        sendState=(phase,extra)=>client.send(JSON.stringify({
          ...packet,sequence:++sequence,view:{...packet.view,phase,invite:undefined,choice:1,...extra}
        }));
      }
      client.send(data);
    });
  });
  const live=f.origin+"/api/tournaments/live";
  await page.route(live,async route=>{
    const cmd=route.request().postDataJSON();
    if (!["retry","abort","operation-status"].includes(cmd.action)) return route.fallback();
    history.push(cmd.action);
    if(cmd.action==="operation-status") {
      assert.ok(ignored && cmd.operationId===ignored);
      assert.equal(cmd.operation,history.at(-2));
      assert.equal(cmd.choice,1);
      assert.equal("phase" in cmd,false);
      const status=cmd.operation==="abort" || closeOnRetry ? "closed" : "ok";
      await releaseStatus.promise;
      await route.fulfill({json:{status}});
      return;
    }
    assert.ok(cmd.confirmed===true && cmd.choice===1);
    ignored=cmd.operationId;
    await route.fulfill({status:200,contentType:"application/json",body:"{"});
  });

  const topic=f.origin+"/dashboard/tournaments/"+plan.id;
  await page.goto(topic);
  await button(page,"試合を追加").waitFor();
  const open=async()=>{
    await button(page,"開室する").first().click();
    await page.locator('[name="passcode"]').fill("合図のことば");
    await button(page,"確認して開室").click();
    await line(page,"この画面で進行中").waitFor();
  };
  const notify=(phase,extra)=>{
    scripted=true;
    sendState(phase,extra);
  };
  const saved=()=>page.evaluate(id=>!!sessionStorage.getItem("dakenbu_tournament_seat:"+id),plan.id);
  const decide=async (operation,expected)=>{
    releaseStatus=Promise.withResolvers();
    const checking=line(page,"操作の結果を確認中です。");
    let read;
    try {
      await button(page,operation==="retry"?"再試行":"中止して閉室").click();
      await checking.waitFor();
      assert.ok(await button(page,"中止して閉室").isDisabled());
      read=page.waitForResponse(r=>r.url()===live && r.request().postDataJSON().action==="operation-status");
    } finally {
      releaseStatus.resolve();
    }
    const response=await read;
    assert.equal((await response.json()).status,expected);
    await checking.waitFor({state:"detached"});
  };
  const checkClosed=async (operations)=>{
    assert.equal(await saved(),false,"player seat after closure");
    assert.ok(await line(page,"閉室しました。").isVisible(),"closed after status lookup");
    for (const text of ["この画面で進行中","選手席","未保存","操作の結果を確認中です。"])
      assert.equal(await line(page,text).count(),0,text);
    for (const label of ["中止して閉室","再試行","結果を残して閉室","参加を取り消す","名簿を確認して準備OK"])
      assert.equal(await button(page,label).count(),0,label);
    assert.deepEqual(history,operations.flatMap(op=>[op,"operation-status"]));
    assert.equal(confirmed,operations.includes("abort")?1:0);
    assert.equal(errors,0);
  };
  return {page,open,notify,saved,decide,checkClosed};
}

for (const webkit of [false,true]) test("保存と発表の画面・320px "+(webkit?"WebKit":"Chrome"),async t=>{
  const {page,open,notify,decide,checkClosed}=await publication(t,webkit);
  await fit(page,"大会詳細");
  await button(page,"大会の設定を編集").click();
  await fit(page,"大会の設定");
  await button(page,"キャンセル").click();
  await open();
  const withheld=async text=>{
    await line(page,text).first().waitFor();
    for(const label of ["中止して閉室","再試行","結果を残して閉室","大会を終了","開室する"])
      assert.equal(await button(page,label).count(),0,label+" during "+text);
    assert.equal(await line(page,"葵").count(),0);
    assert.equal(await page.locator(".exchange-score").count(),0);
    await button(page,"大会を削除").waitFor();
  };
  notify("saving",{result:resultExample});
  await withheld("保存待ち");
  notify("checking",{result:resultExample});
  await withheld("確認中");
  notify("failed",{result:resultExample});
  await line(page,"未保存").first().waitFor();
  assert.equal(await page.locator(".exchange-score").count(),0);
  await decide("retry","ok");
  await line(page,"進行画面の接続を確認中です。").waitFor();
  assert.equal(await line(page,"閉室しました。").count(),0);
  notify("saving");
  await withheld("保存待ち");
  notify("published",{result:{outcome:"blue",values:{blue:0,white:0},noRecord:["white"]}});
  await button(page,"結果を残して閉室").waitFor();
  const score=page.locator(".exchange-score");
  await score.waitFor();
  assert.equal(await score.locator('[data-exchange-team="blue"] strong').innerText(),"0");
  assert.match(await score.locator('[data-exchange-team="white"]').innerText(),/記録なし/);
  assert.equal(await score.locator('[data-exchange-team="white"] strong').count(),0);
  assert.equal(await line(page,"個人番付").count(),0);
  assert.equal(await button(page,"開室する").count(),0);
  // Isolate the unrestricted projection for the same fixture's score data.
  const players=resultExample.players.map((p,i)=>i===0?{...p,name:"長い表示名".repeat(4)}:p);
  notify("published",{result:{...resultExample,players}});
  await line(page,"個人番付").waitFor();
  await fit(page,"発表");
  await screenshot(page,"award");
  notify("failed");
  await decide("abort","closed");
  await checkClosed(["retry","abort"]);
});

// An abort also ends the director on ordinary success. A retry must only
// do so when the status lookup itself confirms closure.
for (const webkit of [false,true]) for (const [operation,label] of [["abort","中止"],["retry","再試行"]]) {
  test(label+"の照会で閉室が確定したら兼任の選手席と進行操作を解除する "+(webkit?"WebKit":"Chrome"),async t=>{
    const {page,open,notify,saved,decide,checkClosed}=await publication(t,webkit,operation==="retry");
    await open();
    await button(page,"自分も打つ").click();
    await page.getByRole("checkbox",{name:/記録の保存/}).check();
    await page.locator('[name="name"]').fill("運営選手");
    await page.locator('[name="team"]').selectOption("blue");
    await page.locator('[name="passcode"]').fill("合図のことば");
    await button(page,"参加を申し込む").click();
    await line(page,"選手席").waitFor();
    await button(page,"参加を取り消す").waitFor();
    assert.ok(await saved());
    notify("failed");
    await decide(operation,"closed");
    await checkClosed([operation]);
  });
}
