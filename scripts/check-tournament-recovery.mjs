import assert from "node:assert/strict";
import { build } from "esbuild";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { fixture, opening } from "./check-tournament-helpers.mjs";
import { name } from "./local-worker.mjs";

// A test-only Worker around the built application. Its controls exist only
// in this Miniflare instance. No debug endpoints or test clocks ship.
const {outputFiles} = await build({
  entryPoints:["src/worker/tournament/recovery.ts"],bundle:true,write:false,format:"iife",globalName:"offlineRecovery",
});
const f = await fixture(`
  import app, { TournamentLive as Room } from "./worker.js";
  ${outputFiles[0].text}
  export * from "./worker.js";
  export class TournamentLive extends Room {
    async loseRoom() { this.ctx.abort("test: discard live room"); }
    async fixtureFault({generation, mode}) {
      this.mode = mode;
      if (mode === "missing") {
        await this.ctx.storage.put("close", { generation, event:"lost", nextAt:Date.now()+5000 });
        // Simulate a persisted closure event with a lost alarm.
        await this.ctx.storage.deleteAlarm();
      }
      const contents = await this.ctx.storage.list();
      return { size:contents.size, alarm:await this.ctx.storage.getAlarm() };
    }
    async fetch(request) {
      const notice = new URL(request.url).pathname === "/notice";
      if (notice && this.mode === "missing") return new Response(null,{ status:503 });
      const result = await super.fetch(request);
      if (notice && this.mode === "acknowledgement") return new Response(null,{ status:503 });
      return result;
    }
  }
  export default {async fetch(request,env,ctx) {
    if (new URL(request.url).pathname !== "/api/_fixture") return app.fetch(request,env,ctx);
    const { action, entry } = await request.json();
    const ledger = ctx.exports.TournamentLedger.getByName("recovery-v1");
    if (action === "fault") {
      return Response.json(await ctx.exports.TournamentLive.getByName(entry.id).fixtureFault(entry));
    }
    if (action === "restart") {
      try { await ctx.exports.TournamentLive.getByName(entry).loseRoom(); }
      catch { return Response.json(true); }
      return Response.json(false);
    }
    if (action === "tick") {
      const work = [];
      await app.scheduled({cron:"* * * * *",scheduledTime:Date.now()},env,{
        exports:ctx.exports,waitUntil(promise){work.push(promise)}
      });
      await Promise.all(work);
      return Response.json(true);
    }
    if (action === "history") return Response.json(await ledger.readPage(0));
    if (action === "lose-anchor-reply") {
      let writes=0;
      const saved=await offlineRecovery.establishRecoveryAnchor(env.DB,entry,{
        readPage:seq=>ledger.readPage(seq),
        readAnchor:id=>ledger.readAnchor(id),
        async anchor(record){
          writes++;
          await ledger.anchor(record);
          await new Promise(resolve=>setTimeout(resolve,15));
          throw new Error("lost reply");
        }
      });
      return Response.json({writes,capturedAt:saved?.capturedAt,seq:saved?.seq});
    }
    try {
      if (action === "append") await ledger.append(entry);
      if (action === "anchor") await ledger.anchor(entry);
      if (action === "verify") return Response.json(await ledger.readAnchor(entry));
      if (action === "baseline") return Response.json(await ledger.readBaseline());
      if (action === "discard") await ledger.discardThrough(entry);
      return Response.json(true);
    } catch { return Response.json(false); }
  }};
`);
const { db, mf, origin, live, plan, open, manage } = f;
async function internal(action, entry) {
  const response = await mf.dispatchFetch(origin+"/api/_fixture",{method:"POST",body:JSON.stringify({action,entry})});
  assert.equal(response.status,200);
  return response.json();
}
const tick = () => internal("tick");
const history = () => internal("history");
const count = table => db.prepare("SELECT count(*) n FROM "+table).first("n");
try {
  const owner = await f.account();
  const first = await plan(owner, {count:2});
  const other = await plan(owner);
  const one = await open(owner,first);
  const two = await open(owner,other);
  const entry = {action:"invite",invite:one.socket.view.invite,screenProof:randomUUID()};
  const t = Date.now();
  await db.prepare("UPDATE tournament_matches SET start_deadline=? WHERE id=?").bind(t-1,one.auth.matchId).run();
  await live(null,entry,["denied","closed","pending"]);
  await tick();
  await live(null,entry,["denied","closed"]);
  const expired = await manage(owner,first.id);
  assert.equal(expired.currentMatch,null);
  assert.equal(expired.matches[0].outcome,"expired");
  assert.equal(expired.matches[0].closedAt,t);
  assert.equal((await manage(owner,other.id)).currentMatch,two.auth.matchId);
  await live(owner,opening(expired),["denied","closed"]);
  await tick();
  const resumed = await open(owner,expired,1);
  assert.equal(resumed.auth.generation,2);
  await live(null,entry,["denied","closed"]);
  assert.equal((await manage(owner,first.id)).openedAt,expired.openedAt);
  await db.prepare("UPDATE tournament_rooms SET absent_at=? WHERE tournament_id=?").bind(Date.now()-1,other.id).run();
  await tick();
  const absent = (await manage(owner,other.id)).matches[0];
  assert.equal(absent.reason,"absence");
  assert.equal(absent.outcome,"cancelled");
  console.log("Signup deadline, host absence, second room and parallel tournament isolated");

  // A live object has active timers and sockets. Force a restart rather
  // than waiting for an idle eviction, which cannot exercise this path.
  assert.ok(await internal("restart",first.id));
  await tick();
  const lost = await manage(owner,first.id);
  assert.equal(lost.matches[1].reason,"lost");
  assert.equal(lost.matches[1].outcome,"cancelled");
  assert.equal(lost.currentMatch,null);
  await manage(owner,first.id,{op:"end",listVersion:lost.listVersion,pendingCount:0});
  await tick();
  assert.equal((await manage(owner,first.id)).status,"ended");
  const before = await history();
  assert.equal(before.tail,2);
  assert.equal(before.entries.filter(e=>e.kind==="open").length,2);
  await mf.unsafeEvictDurableObject(name,"TournamentLedger",{name:"recovery-v1"});
  assert.deepEqual(await history(),before);

  // Simulate an acknowledgement lost immediately after transfer. The
  // single immutable event remains unique on retry, including on restart.
  await manage(owner,first.id,{op:"delete",confirmed:true});
  const pending = await db.prepare("SELECT seq,kind,recovery_key AS recoveryKey,at,expires_at AS expiresAt FROM tournament_recovery_outbox").first();
  assert.equal(pending.kind,"delete");
  assert.equal(await internal("append",pending),true);
  await tick();
  assert.equal((await history()).tail,3);
  assert.equal(await count("tournament_recovery_outbox"),0);
  assert.equal(await count("tournament_erasures"),0);
  assert.equal(await internal("append",{...pending,at:pending.at+1}),false);
  assert.equal(await internal("append",{kind:"gap",seq:5,at:Date.now()}),false);
  assert.equal(await internal("discard",3),false);

  await manage(owner,other.id,{op:"delete",confirmed:true});
  // Expire a single undelivered tail event before the next transfer.
  await db.prepare("UPDATE tournament_recovery_outbox SET erase_by=?").bind(Date.now()-1).run();
  await tick();
  const { tail,gap,gapRevision,entries } = await history();
  assert.equal(gapRevision,1);
  assert.equal(tail,4);
  assert.equal(gap,tail);
  assert.deepEqual(Object.keys(entries.at(-1)).sort(),["at","kind","seq"]);
  const backupId=randomUUID();
  assert.equal(await internal("baseline"),null);
  assert.equal(await internal("anchor",{seq:tail,gap:0,gapRevision,backupId,capturedAt:Date.now()}),false);
  const capture=await internal("lose-anchor-reply",backupId);
  assert.equal(capture.writes,1);
  assert.equal(capture.seq,tail);
  assert.ok(capture.capturedAt<Date.now());
  const base={seq:tail,gap,gapRevision,backupId,capturedAt:capture.capturedAt};
  assert.equal(await internal("anchor",{...base,capturedAt:Date.now()}),false);
  assert.deepEqual(await internal("verify",base.backupId),base);
  assert.equal(await internal("anchor",base),true);
  assert.equal(await internal("anchor",{...base,backupId:randomUUID()}),false);
  await mf.unsafeEvictDurableObject(name,"TournamentLedger",{name:"recovery-v1"});
  assert.deepEqual(await internal("baseline"),base);

  // Late redaction of an earlier event is a new gap even though its
  // sequence is lower than the previously missing tail. Re-delivery
  // of that same redaction must not invalidate another clean backup.
  const late = {kind:"gap",seq:2,at:Date.now()};
  assert.equal(await internal("append",late),true);
  assert.equal((await history()).gap,gap);
  assert.equal((await history()).gapRevision,2);
  assert.equal(await internal("baseline"),null);
  assert.equal(await internal("anchor",base),false);
  const fresh = {...base,backupId:randomUUID(),capturedAt:Date.now(),gapRevision:2};
  assert.equal(await internal("anchor",fresh),true);
  assert.equal(await internal("append",late),true);
  assert.deepEqual(await internal("baseline"),fresh);
  assert.equal(await count("tournaments"),0);
  assert.equal(await count("tournament_recovery_outbox"),0);
  assert.equal(await count("tournament_erasures"),0);
  console.log("Room loss, automatic collection, retained deletion ledger and redacted tail verified");

  // A lost notification must not block later tournaments. The following
  // sweep loses only its acknowledgement after erasing the first room.
  const stalled = await plan(owner);
  const later = await plan(owner);
  const lateRoom = await open(owner,stalled);
  await open(owner,later);
  const fault = mode => internal("fault",{id:stalled.id, generation:lateRoom.auth.generation, mode});
  assert.deepEqual(await fault("missing"),{size:1,alarm:null});
  await manage(owner,stalled.id,{op:"delete",confirmed:true});
  await manage(owner,later.id,{op:"delete",confirmed:true});
  await tick();
  assert.equal(await count("tournament_erasures"),1);
  assert.equal(await db.prepare("SELECT tournament_id FROM tournament_erasures").first("tournament_id"),stalled.id);
  await manage(owner,stalled.id,undefined,404);
  const stale = {action:"invite",invite:lateRoom.socket.view.invite,screenProof:randomUUID()};
  // The first failed permission check can precede the room's next poll.
  // It may offer a retry, but must not give out a receipt or any details.
  const reply = await live(null,stale,["denied","closed","pending"]);
  if (reply.status === "pending") {
    assert.deepEqual(Object.keys(reply).sort(),["retryMs","status"]);
    await pause(reply.retryMs);
  }
  await live(null,stale,["denied","closed"]);
  assert.deepEqual(await fault("acknowledgement"),{size:1,alarm:null});
  await tick();
  assert.equal(await count("tournament_erasures"),1);
  assert.deepEqual(await fault("restore"),{size:0,alarm:null});
  await tick();
  await tick();
  assert.equal(await count("tournament_erasures"),0);
  assert.equal(await count("tournament_open_operations"),0);
  assert.deepEqual(await fault("restore"),{size:0,alarm:null});
  console.log("Missing erasure, missing alarm, lost acknowledgement and independent later cleanup verified");
} finally { await f.dispose(); }
