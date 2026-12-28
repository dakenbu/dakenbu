// The response is genuine. Hold either the response or the subsequent
// identity check until the permission granted in D1 has expired.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { matchBrowser } from "../live-browser.mjs";
import { fixture, readLocalResponse } from "../check-tournament-helpers.mjs";
import { resultExample } from "../../src/shared/tournament/examples.ts";

for (const webkit of [false,true]) test("閲覧期限をまたぐ管理照会 "+(webkit?"WebKit":"Chrome"),async t=>{
  const f=await fixture();
  t.after(()=>f.dispose());
  const browser=await matchBrowser(f.origin,webkit);
  t.after(()=>browser.close());
  const owner=await f.account();
  const marker="閲覧終了直前の大会名";
  for (const detail of [true,false]) {
    const event=await f.plan(owner);
    const page=await browser.newPage();
    page.setDefaultTimeout(15000);
    await page.context().addCookies([{name:"dakenbu_session",value:owner.token,url:f.origin,httpOnly:true,sameSite:"Lax"}]);
    await page.addInitScript(text=>{
      window.revealed=false;
      const observer=new MutationObserver(records=>{
        for (const record of records) for (const node of record.addedNodes) {
          if (node.textContent?.includes(text) || node.textContent?.includes("個人番付")) window.revealed=true;
        }
      });
      observer.observe(document,{childList:true,subtree:true});
    },marker);
    const suffix=detail?"/"+event.id:"";
    let checks=0;
    let delayed=false;
    let awaitingIdentity=false;
    await page.route(f.origin+"/api/auth/tournament-session",async route=>{
      if (!awaitingIdentity) return route.continue();
      awaitingIdentity=false;
      const response=await readLocalResponse(route);
      await delay(3000);
      delayed=true;
      await route.fulfill({response});
    });
    await page.route(f.origin+"/api/tournaments"+suffix,async route=>{
      assert.equal(route.request().method(),"GET");
      if (++checks!==1) return route.continue();
      const expiry=Date.now()+1000;
      const start=expiry-31*86_400_000;
      await f.db.batch([
        f.db.prepare("UPDATE tournaments SET name=?,generation=1,created_at=?,opened_at=?,ended_at=?,expires_at=? WHERE id=?")
          .bind(marker,start-1000,start,start+100_000,expiry,event.id),
        f.db.prepare("UPDATE tournament_matches SET generation=1,opened_at=?,start_deadline=?,published_at=?,closed_at=?,outcome='completed',result_json=? WHERE tournament_id=?")
          .bind(start,start+60_000,start+65_000,start+70_000,JSON.stringify(resultExample),event.id),
      ]);
      const response=await readLocalResponse(route);
      const payload=await response.json();
      assert.ok(payload.now<expiry);
      if (detail) {
        assert.deepEqual(payload.tournament.matches[0].result,resultExample);
        await delay(3000);
        delayed=true;
      } else {
        assert.ok(payload.tournaments.some(e=>e.name===marker));
        awaitingIdentity=true;
      }
      await route.fulfill({response});
    });
    await page.goto(f.origin+"/dashboard/tournaments"+suffix);
    await page.getByText(detail?"この大会の閲覧は終了しました。":"まだ大会がありません。",{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.revealed),false,"data was rendered after its deadline");
    assert.ok(delayed && checks>=2,"a delayed read must trigger a fresh GET");
    await page.close();
  }
});

for (const webkit of [false,true]) test("下書き期限をまたぐ初回開室 "+(webkit?"WebKit":"Chrome"),async t=>{
  const f=await fixture();
  t.after(()=>f.dispose());
  const browser=await matchBrowser(f.origin,webkit);
  t.after(()=>browser.close());
  const owner=await f.account();
  for (const result of ["late","lost","unopened"]) {
    const event=await f.plan(owner);
    const page=await browser.newPage();
    page.setDefaultTimeout(12000);
    await page.context().addCookies([{name:"dakenbu_session",value:owner.token,url:f.origin,httpOnly:true,sameSite:"Lax"}]);
    const button=name=>page.getByRole("button",{name,exact:true});
    const expired=page.getByText("この大会の閲覧は終了しました。",{exact:true});
    let expiry, original, openedAt, checks=0, openings=0, tickets=0, queries=0;
    await page.route(f.origin+"/api/tournaments/"+event.id,async route=>{
      if (checks++===0) {
        expiry=Date.now()+2500;
        await f.db.prepare("UPDATE tournaments SET created_at=?,expires_at=? WHERE id=?")
          .bind(expiry-90*86_400_000,expiry,event.id).run();
      }
      await route.continue();
    });
    await page.route(f.origin+"/api/tournaments/live",async route=>{
      const cmd=route.request().postDataJSON();
      if (cmd.action==="open") {
        openings++;
        original=cmd;
        const reply=await f.live(owner,cmd,"opened");
        openedAt=(await f.manage(owner,event.id)).openedAt;
        await delay(Math.max(0,expiry-Date.now())+800);
        return route.fulfill(result==="late"?{json:reply}:{status:503,body:""});
      }
      if (cmd.action==="open-status") {
        queries++;
        assert.ok(cmd.operationId===original.operationId && cmd.controlProof===original.controlProof);
      }
      if (cmd.action==="takeover") assert.fail("unexpected takeover");
      if (cmd.action==="ticket") {
        tickets++;
        assert.ok(cmd.controlProof===original.controlProof);
      }
      return route.continue();
    });
    await page.goto(f.origin+"/dashboard/tournaments/"+event.id);
    await button("開室する").waitFor();
    if (result==="unopened") {
      await expired.waitFor();
      assert.ok(checks>=2,"check the latest expiry in D1");
      assert.equal(await page.getByRole("heading",{name:event.name,exact:true}).count(),0);
      assert.equal(openings,0);
    } else {
      await button("開室する").click();
      await button("確認して開室").click();
      const live=button("自分も打つ");
      await live.or(expired).waitFor();
      assert.equal(await expired.count(),0,"a confirmed opening changed the deadline");
      assert.ok(openedAt>0 && openedAt<expiry && Date.now()>expiry);
      assert.equal(openings,1);
      assert.equal(queries>0,result==="lost");
      assert.ok(tickets>0 && checks>=2);
      assert.equal((await f.manage(owner,event.id)).expiresAt,openedAt+31*86_400_000);
      await f.manage(owner,event.id,{op:"delete",confirmed:true});
    }
    await page.close();
  }
});
