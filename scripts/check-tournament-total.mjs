// Two real 60-second games in the same competition, on the built Worker.
// Chrome and Playwright WebKit use independent browser contexts. No clock
// changes, fabricated points, real accounts or external authentication.
import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import { fixture, visitPrivatePage } from "./check-tournament-helpers.mjs";
import { matchBrowser } from "./live-browser.mjs";
import { typeKeys, checkWinningSide, watchPrompts } from "./exchange-browser.mjs";

const button = (page,name) => page.getByRole("button",{name,exact:true});
const action = (page,name) => button(page,name).click();
const until = async (check,label,timeout=10000) => {
  const start=Date.now();
  while(Date.now()-start<timeout) {
    if(await check()) return;
    await pause(35);
  }
  throw new Error("Timed out waiting for "+label);
};

// Lose exactly one *accepted* HTTP reply inside the local Worker. A
// simultaneous batch can return 'pending' to any particular player. Let
// that answer reach the client, including the normal websocket recovery.
const f = await fixture(`
  import app from "./worker.js";
  export * from "./worker.js";
  let dropped = 0;
  export default {async fetch(request,env,ctx) {
    const path = new URL(request.url).pathname;
    if (path === "/api/_fixture") return Response.json(dropped);
    const response = await app.fetch(request,env,ctx);
    if (!dropped && path === "/api/tournaments/live" && request.method === "POST" && response.ok) {
      const data = await response.clone().json();
      if (!dropped && data.status === "scores" && data.receipt === "accepted") {
        dropped++;
        return new Response(null, {status:503,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
      }
    }
    return response;
  }};
`);
const { db, origin, manage } = f;
const browsers = [];
const wins = process.env.TOURNAMENT_MODE === "wins";
const participants = Number(process.env.LIVE_PLAYERS ?? (wins ? 6 : 4));
assert.ok(Number.isInteger(participants) && participants>=4 && participants<=20 && participants%2===0);
const errors = new Set();
let active = 0;
const saved = [];
let previousInvite;

async function device(actor,n) {
  const browser = browsers[n % browsers.length];
  const page = await browser.newPage({locale:"ja-JP",viewport:{width:n===1?390:1120,height:860}});
  page.setDefaultTimeout(15000);
  await page.context().addCookies([{name:"dakenbu_session",value:actor.token,url:origin,httpOnly:true,sameSite:"Lax"}]);
  await page.addInitScript(watchPrompts);
  // The observer reads the browser's clock without waiting for Playwright.
  // A separate timer helps distinguish a busy tab from a late start signal.
  await page.addInitScript(losePong => {
    window.syncReplies=0;
    const WebSocketImpl = window.WebSocket;
    window.WebSocket = class extends WebSocketImpl {
      constructor(...args) {
        super(...args);
        this.addEventListener("message", event => {
          const {type,view} = JSON.parse(event.data);
          if (type==="pong") {
            // Drop only the last player's first reply, before the app sees it.
            if (losePong && !window.lostPong) {
              window.lostPong=true;
              event.stopImmediatePropagation();
            } else window.syncReplies++;
            return;
          }
          const game = view?.game;
          if (!game?.words || window.startSample?.at === game.startsAt) return;
          const sample = window.startSample = { at:game.startsAt, notice:Date.now() };
          setTimeout(() => { sample.timer = Date.now(); }, game.startsAt - sample.notice);
        });
      }
    };
  },active===1 && n===participants-1);
  page.on("dialog",dialog=>void dialog.accept());
  page.on("pageerror",()=>errors.add("page exception"));
  const client = { actor, page, view:{}, scores:0, prompts:null, states:new Set() };
  page.on("request",req=>{
    const url = new URL(req.url());
    if (!url.pathname.startsWith("/api/tournaments")) return;
    if (url.search || (client.view.director?.invite && url.href.includes(client.view.director.invite))) errors.add("credential URL");
    if (url.pathname==="/api/tournaments/live" && req.postDataJSON()?.action==="scores") client.scores++;
  });
  page.on("websocket",socket=>{
    let prior = -1;
    socket.on("framereceived",({payload})=>{
      const message = JSON.parse(payload);
      if (message.type!=="state") return;
      const v = message.view;
      if (message.sequence<=prior) errors.add("out-of-order view");
      prior=message.sequence;
      if (v.role==="director" && (v.game?.words || v.game?.order)) errors.add("prompts to non-input screen");
      if (v.role==="player" && (v.invite || v.roster.some(r=>r.affiliation))) errors.add("private list");
      if (v.phase!=="published" && v.result) errors.add("premature result");
      if (v.phase==="published" && active===1 && v.role==="director" && v.result?.players) errors.add("dual role disclosure");
      if (v.role==="player" && v.game?.words && v.game?.order) {
        const signature = JSON.stringify([v.game.words,v.game.order]);
        if(client.prompts && client.prompts!==signature) errors.add("changed prompts");
        client.prompts=signature;
      }
      client.view[v.role]=v;
      client.states.add(v.phase);
    });
  });
  return client;
}

async function signup(client,n) {
  const page=client.page;
  await page.getByText("大会記録あり",{exact:true}).waitFor();
  await page.getByRole("checkbox",{name:/記録の保存/}).check();
  await page.locator('input[name="name"]').fill("選手"+(n+1));
  await page.locator('select[name="team"]').selectOption(n%2?"white":"blue");
  await page.locator('input[name="affiliation"]').fill("所属非公開"+n);
  await action(page,"参加を申し込む");
  await page.getByText("選手席",{exact:true}).waitFor();
}

async function play(host,tour,owner,second,round) {
  const {page} = host;
  active = round;
  host.view={};
  host.prompts=null;
  host.states.clear();
  host.scores=0;
  await action(page,"開室する");
  await action(page,"確認して開室");
  await until(()=>host.view.director?.invite,"new room");
  const invite=host.view.director.invite;
  assert.ok(invite && invite!==previousInvite);
  previousInvite=invite;
  assert.equal(host.view.director.generation,round);
  assert.equal(host.view.director.roster.length,0);
  const players=[];
  for (let n=0;n<participants;n++) {
    const dual = round===1 && n===0;
    const client = dual ? host : await device(await f.account(),n);
    players.push(client);
    if (dual) await action(page,"自分も打つ");
    else await visitPrivatePage(client.page,origin+"/tournaments/join#"+invite);
    await signup(client,n);
    assert.ok(!client.page.url().includes("#"));
  }
  await until(()=>host.view.director.roster.length===participants && host.view.director.roster.every(r=>r.connected),"all roster sockets");
  assert.equal(host.view.director.pairs, undefined);
  await action(page,"運営者として名簿を確認");
  for(const client of players) await action(client.page,"名簿を確認して準備OK");
  if (round===1) {
    assert.ok(await players.at(-1).page.evaluate(()=>window.lostPong && window.syncReplies>=3),
      "last player must synchronize before confirming the roster");
  }
  await until(()=>host.view.director.canStart,"start enabled");
  const draw = host.view.director.pairs;
  if (wins) {
    assert.equal(draw.length,participants/2);
    await until(()=>players.every(p=>p.view.player.pairs),"draw");
    for (const p of players) {
      assert.deepEqual(p.view.player.pairs,draw);
      await p.page.getByRole("table",{name:"対戦表"}).first().waitFor();
    }
  } else assert.equal(draw,undefined);
  if (round===2) {
    // Deliberately roll back publication. Saving must remain private
    // until the director explicitly retries the same candidate.
    await db.prepare("CREATE TRIGGER unavailable BEFORE UPDATE OF published_at ON tournament_matches BEGIN SELECT RAISE(ABORT, 'local test'); END").run();
  }
  await action(page,"試合を始める");
  await until(()=>players.every(c=>c.view.player?.game?.startsAt),"game signal");
  const { startsAt,endsAt,roundId }=players[0].view.player.game;
  assert.equal(endsAt-startsAt,60_000);
  assert.ok(players.every(c=>c.view.player.game.startsAt===startsAt && c.view.player.game.roundId===roundId));
  await Promise.all(players.map(c=>c.page.locator(".live-stage .tracking-wider").waitFor()));
  const counts = players.map((_,i)=>2+(i%3)+(i%2===round-1?5:0));
  await Promise.all(players.map((c,i)=>typeKeys(c.page,counts[i])));
  assert.ok(players.every(c=>c.prompts && c.prompts===players[0].prompts));
  const timings=await Promise.all(players.map((c,n)=>c.page.evaluate(n=>{
    const {at,notice,timer}=window.startSample;
    return {browser:n%2?"WebKit":"Chrome", lead:at-notice, timer:timer-at, prompt:window.firstPromptAt-at};
  },n)));
  if(process.env.LIVE_TRACE || timings.some(t=>t.prompt>150)) console.table(timings);
  const firstPrompts=timings.map(t=>t.prompt+startsAt);
  assert.ok(firstPrompts.every(at=>at>=startsAt),"prompts before the scheduled start");
  const current=async()=> (await manage(second,tour.id)).matches[round-1];
  const during=await current();
  assert.equal(during.result,null);
  assert.equal(during.phase,"playing");
  assert.equal(during.outcome,null);
  console.log("Game",round,"players",participants,"first prompt spread (local ms)",Math.max(...firstPrompts)-Math.min(...firstPrompts));

  // Lose just one session lookup on an authenticated player and on the
  // director who is also typing. An unknown probe must not destroy a
  // working input channel or the submission that is due three seconds later.
  if (round===1) {
    await pause(Math.max(0,endsAt-Date.now()-3200));
    await Promise.all(players.slice(0,2).map(async ({page},index)=>{
      const probe = origin+"/api/auth/tournament-session";
      await page.route(probe,route=>route.fulfill({status:503,body:""}),{times:1});
      const lost = page.waitForResponse(r=>r.url()===probe && r.status()===503);
      await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
      await lost;
      await pause(80);
      assert.ok(await page.locator(".live-stage .tracking-wider").isVisible(),"session probe interrupted play");
      await typeKeys(page,1);
      counts[index]++;
    }));
    console.log("Verified uninterrupted typing after individual and dual-role session lookup loss");
  }
  await pause(Math.max(0,endsAt-Date.now()-250));
  await until(()=>host.states.has("saving") || host.states.has("checking"),"saving");
  const hold=await current();
  assert.ok(["saving","checking"].includes(hold.phase));
  assert.equal(hold.result,null);
  assert.equal(hold.publishedAt,null);
  assert.ok(players.every(c=>c.scores>0 || Date.now()<endsAt+4000));
  if(round===2) {
    await button(page,"再試行").waitFor({ timeout:20000 });
    const failed=await current();
    assert.equal(failed.phase,"failed");
    assert.equal(failed.result,null);
    assert.equal(failed.outcome,null);
    assert.ok(!host.view.director.result && players.every(c=>!c.view.player.result));
    await db.prepare("DROP TRIGGER unavailable").run();
    await action(page,"再試行");
  }
  await until(()=>host.view.director?.phase==="published" && players.every(c=>c.view.player?.phase==="published"),"publication",20000);
  const announced=await current();
  assert.ok(announced.publishedAt>=endsAt+2000);
  assert.equal(announced.outcome,"completed");
  assert.equal(!!announced.result.players,round===2);
  const winner=round===1?"blue":"white";
  const expected={blue:0,white:0};
  if (wins) {
    expected[winner]=participants/2;
    assert.deepEqual(announced.result.pairs,draw.map(pair=>({...pair,outcome:winner})));
    assert.deepEqual(host.view.director.result,announced.result);
    if (round===1) assert.deepEqual(Object.keys(announced.result).sort(),["outcome","pairs","values"]);
  } else counts.forEach((keys,i)=>expected[i%2?"white":"blue"]+=keys*10);
  assert.deepEqual(announced.result.values,expected);
  assert.equal(announced.result.outcome,winner);
  for (const client of players) {
    assert.ok(client.scores>0);
    assert.deepEqual(client.view.player.result.values,expected);
    assert.ok(!JSON.stringify(client.view.player).includes("所属非公開"));
  }
  const publicScreen=players[1].page;
  await publicScreen.locator(".exchange-score").first().waitFor();
  await checkWinningSide(publicScreen.locator("main"),winner);
  for(const client of [host,...players]) {
    assert.ok(await client.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"horizontal overflow");
    const stores=await client.page.evaluate(()=>JSON.stringify([history.state,sessionStorage,localStorage]));
    for(const value of [invite,"所属非公開","wordLogs","controlProof","inputProof","screenProof","result_json"]) {
      assert.ok(!stores.includes(value),"sensitive data in browser storage");
    }
  }
  assert.equal(await (await f.mf.dispatchFetch(origin+"/api/_fixture")).json(),1);
  if (round===2) {
    // Withdrawal by a participant must not delete an already published result.
    await f.api(players[2].actor,"/api/auth/account",{},200,"DELETE");
    assert.equal((await current()).result.players.length,participants);
  }
  await action(page,"結果を残して閉室");
  await until(async()=>!!(await current()).closedAt,"closure");
  const closed=await current();
  assert.equal(closed.result.players.length,participants);
  const list=closed.result.players;
  assert.equal(new Set(list.map(row=>row.number)).size,participants);
  for(let i=0;i<participants;i++) {
    const row=list.find(p=>p.name==="選手"+(i+1));
    assert.ok(row);
    assert.equal(row.status,"accepted");
    assert.equal(row.score,counts[i]*10);
    assert.equal(row.team,i%2?"white":"blue");
    assert.deepEqual(Object.keys(row).sort(),["name","number","score","status","team"]);
  }
  assert.equal(await db.prepare("SELECT count(*) n FROM tournament_matches WHERE tournament_id=? AND published_at IS NOT NULL")
    .bind(tour.id).first("n"),round);
  const raw=await db.prepare("SELECT result_json FROM tournament_matches WHERE id=?").bind(closed.id).first("result_json");
  assert.deepEqual(JSON.parse(raw),closed.result);
  assert.ok(!raw.includes(owner.id));
  assert.ok(!raw.includes("所属非公開"));
  saved.push(closed);
  await Promise.all(players.filter(c=>c!==host).map(c=>c.page.close()));
  assert.equal(errors.size,0,[...errors].join(", "));
  console.log("Verified game",round,"submission count",list.length,"publication delay (local ms)",announced.publishedAt-endsAt);
}

try {
  browsers.push(await matchBrowser(origin));
  browsers.push(await matchBrowser(origin,true));
  const owner=await f.account();
  const other=await f.account(owner.id);
  const tour=await f.plan(owner,{loginRequired:true,teamSize:participants/2});
  const host=await device(owner,0);
  await host.page.goto(origin+"/dashboard/tournaments/"+tour.id);
  if (wins) {
    await action(host.page,"編集");
    await host.page.locator('select[name="mode"]').selectOption("wins");
    await action(host.page,"試合の変更を保存");
    await until(async()=> (await manage(other,tour.id)).matches[0].config.mode==="wins","wins selected");
  }
  await play(host,tour,owner,other,1);
  await action(host.page,"再試合を追加");
  await until(async()=> (await manage(other,tour.id)).matches.length===2,"new match");
  const next=await manage(other,tour.id);
  assert.equal(next.matches[1].config.mode,wins ? "wins" : "total");
  assert.equal(next.matches[1].result,null);
  assert.equal(next.matches[1].status,"pending");
  assert.notEqual(next.matches[0].id,next.matches[1].id);
  await play(host,tour,owner,other,2);
  await action(host.page,"大会を終了");
  await action(host.page,"確認して大会を終了");
  await until(async()=> (await manage(other,tour.id)).status==="ended","manual end");
  const after=await manage(other,tour.id);
  assert.equal(after.generation,2);
  assert.equal(after.expiresAt,after.openedAt+31*86_400_000);
  assert.deepEqual(after.matches,saved);
  for(const table of ["scores","notification_logs","room_members","tournament_connections","tournament_rooms"]) {
    assert.equal(await db.prepare("SELECT count(*) n FROM "+table).first("n"),0);
  }
  await manage(owner,tour.id,{op:"delete",confirmed:true});
  await manage(owner,tour.id,undefined,404);
  assert.equal(await db.prepare("SELECT count(*) n FROM tournament_matches").first("n"),0);
  console.log("Both 60-second matches, closed results, early deletion and no ordinary ranking writes verified");
} finally {
  await Promise.all(browsers.map(browser=>browser.close()));
  await f.dispose();
}
