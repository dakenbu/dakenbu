// Built Worker, local D1 and real WebSockets. No public endpoint or delivery.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { tournamentExample, matchExample } from "../src/shared/tournament/examples.ts";
import { fixture, apply, opening, director, scope, player } from "./check-tournament-helpers.mjs";

const f = await fixture();
const { api, manage, account, live, connect, plan, open, db } = f;
const credentials = () => ({ operationId:randomUUID(), controlProof:randomUUID() });
const failure = ["denied","closed"];
const phrase = randomUUID().slice(0,10);
const challenge = (invite,screenProof = randomUUID()) => ({ action:"invite",invite,screenProof });
const closing = auth => ({ action:"close",phase:"lobby",...auth,operationId:randomUUID() });

try {
  const owner = await account();
  const second = await account(owner.id);
  const other = await account();
  const signedPlayer = await account();
  await manage(other,"",undefined,403);
  await manage(other,"",tournamentExample,403);
  await f.allowOrganizer(other);
  const initial = await plan(owner,{ count: 2, loginRequired:true, passcodeRequired:true });
  const id = initial.id;
  assert.equal((await manage(owner)).tournaments.length,1);
  assert.equal((await manage(other)).tournaments.length,0);
  await manage(null,id,undefined,401);
  await manage(other,id,undefined,404);
  await manage(other,id,{op:"delete",confirmed:true},404);
  await manage(owner,id,{op:"add",listVersion:initial.listVersion,
    input:{...matchExample,config:{...matchExample.config,mode:"unsupported"}}},400);
  const edit = {op:"edit",version:initial.version,input:{...tournamentExample,name:"冬の交流戦・午後"}};
  const edited = await manage(owner,id,edit);
  await manage(owner,id,edit,409);
  const matchIds = edited.matches.map(m=>m.id).reverse();
  const t = await manage(owner,id,{op:"reorder",listVersion:edited.listVersion,matchIds});
  assert.deepEqual(t.matches.map(m=>m.id),matchIds);
  console.log("Owner isolation, version conflicts, draft and match order verified");

  await live(other,opening(t,0,phrase),"denied");
  const attempts = [opening(t,0,phrase),opening(t,0,phrase),opening(t,1,phrase)];
  const opened = await Promise.all(attempts.map(cmd=>live(owner,cmd,["opened","denied","pending","closed"])));
  const win = opened.findIndex(res=>res.status==="opened");
  assert.ok(win>=0);
  assert.equal(opened.filter(res=>res.status==="opened").length,1);
  const {controlProof,operationId,matchId} = attempts[win];
  const auth = director(opened[win],controlProof);
  const result = await live(owner,{action:"open-status",generation:t.generation,controlProof,operationId,tournamentId:id,matchId},"opened");
  assert.equal(result.generation,1);
  const first = await connect(owner,auth);
  const {invite} = first.view;
  assert.ok(invite);
  const room = await manage(second,id);
  assert.equal(room.currentMatch,matchId);
  assert.equal(room.matches.filter(m=>m.status==="open").length,1);
  assert.equal(room.expiresAt,room.openedAt+31*86400000);
  const serial = JSON.stringify(room);
  for(const secret of [phrase,invite,controlProof,owner.id,operationId]) assert.ok(!serial.includes(secret));
  await live(owner,{ ...auth,action:"practice" },"denied");
  await live(owner,challenge(invite),"denied");
  await live(other,{ ...auth,action:"ticket" },"denied");
  await live(null,{ ...auth,action:"ticket" },"denied");
  const badOrigin = await f.mf.dispatchFetch(f.origin+"/api/tournaments/live/"+id+"/socket",{
    headers:{ Upgrade:"websocket", Origin:"https://other.example" }
  });
  assert.ok(!badOrigin.webSocket);
  console.log("Concurrent open created one room; no credential in the organizer read model");

  const input = challenge(invite);
  const login = await live(null,input,"login");
  const exchange = { action:"exchange",exchange:login.exchange,operationId:randomUUID(),screenProof:input.screenProof };
  await live(signedPlayer,{...exchange,screenProof:randomUUID()},"denied");
  const receipt = await live(signedPlayer,exchange,"admitted");
  await live(signedPlayer,exchange,"denied");
  const checked = await live(signedPlayer,{...exchange,action:"exchange-status"},"admitted");
  assert.ok(checked.receipt===receipt.receipt);
  await live(other,{...exchange,action:"exchange-status"},"denied");
  const admission = {...scope(receipt),receipt:receipt.receipt,screenProof:input.screenProof};
  const submit = { ...admission,action:"apply",operationId:randomUUID(),returnProof:randomUUID(),accepted:true,team:"blue",
    noticeVersion:first.view.noticeVersion, name:"青葉", affiliation:"非公開の申告",passcode:phrase };
  assert.equal(submit.noticeVersion,2);
  assert.equal((await live(signedPlayer,submit,"denied")).reason,"changed");
  const info = (await live(signedPlayer,{ ...admission,action:"info" },"info")).info;
  assert.equal(info.noticeVersion,submit.noticeVersion);
  assert.equal(info.match.passcodeRequired,true);
  assert.ok(!JSON.stringify(info).includes(phrase));
  await live(signedPlayer,{...submit,accepted:false},"denied");
  assert.equal((await live(signedPlayer,{...submit,noticeVersion:1},"denied")).reason,"changed");
  await live(signedPlayer,{...submit,noticeVersion:info.noticeVersion+1},"denied");
  await live(signedPlayer,{...submit,passcode:"異なる合言葉"},"denied");
  const seatReply = await live(signedPlayer,submit,"seated");
  const again = await live(signedPlayer,{...admission,action:"apply-status",operationId:submit.operationId,
    returnProof:submit.returnProof},"seated");
  assert.equal(again.seatNumber,seatReply.seatNumber);
  const seat = player(seatReply,submit.screenProof,submit.returnProof);
  const spectator = await connect(signedPlayer,seat);
  const roster = await first.wait(view=>view.roster.length===1,"first player");
  assert.equal(roster.roster[0].affiliation,submit.affiliation);
  assert.ok(!JSON.stringify(spectator.view).includes(submit.affiliation));
  // The old director's invitation to compete must cease on takeover.
  const self = { ...auth, action:"self",screenProof:randomUUID() };
  const own = await live(owner,self,"admitted");
  const mine = {...scope(own),receipt:own.receipt,screenProof:self.screenProof};
  await live(owner,{ ...mine,action:"info" },"info");
  const take = {action:"takeover",...scope(auth),controlGeneration:auth.controlGeneration,...credentials()};
  await live(other,take,"denied");
  const moved = await live(second,take,"opened");
  const status = await live(second,{...take,action:"takeover-status"},"opened");
  assert.equal(moved.controlGeneration,status.controlGeneration);
  await live(owner,{...submit,...mine,returnProof:randomUUID(),operationId:randomUUID()},"denied");
  await live(owner,closing(auth),"denied");
  const newAuth = director(moved,take.controlProof);
  const active = await connect(second,newAuth);
  assert.equal(active.view.roster.length,1);
  assert.equal(active.view.roster[0].seatNumber,seatReply.seatNumber);
  await api(signedPlayer,"/api/auth/logout",{});
  await live(signedPlayer,{action:"ticket",...seat},"denied");
  await api(second,"/api/auth/logout",{});
  await live(second,closing(newAuth),"denied");
  const afterLogout = await manage(owner,id);
  const held = afterLogout.matches.find(m=>m.id===matchId);
  const retake = {...take,...credentials(),controlGeneration:held.controlGeneration};
  const returned = await live(owner,retake,"opened");
  const latest = director(returned,retake.controlProof);
  const regained = await connect(owner,latest);
  await live(owner,closing(latest),"closed");
  const done = await manage(owner,id);
  assert.equal(done.currentMatch,null);
  const played = done.matches.find(m=>m.id===matchId);
  assert.equal(played.status,"closed");
  assert.equal(played.result,null);
  assert.ok(!JSON.stringify(done).includes(submit.name));
  await live(signedPlayer,challenge(invite),failure);
  await live(owner,opening(done,done.matches.findIndex(m=>m.id===matchId),phrase),failure);
  for(const s of [first,active,regained,spectator]) s.check();
  console.log("Login exchange, explicit consent, passcode, receipt retry, roster and takeover verified");

  const otherTour = await plan(other);
  const room2 = await open(other,otherTour);
  const guests = [];
  for (let n=0;n<4;n++) guests.push(await apply(f,n===0 ? owner : null,room2.socket.view.invite,n));
  const full = await room2.socket.wait(v=>v.roster.length===4 && v.roster.every(p=>p.connected),"guest roster");
  assert.equal(full.canStart,false);
  for(const {actor,seat} of guests) {
    seat.inputProof=randomUUID();
    await live(actor,{action:"confirm",...seat,revision:full.revision});
  }
  await live(other,{action:"confirm",...room2.auth,revision:full.revision});
  await room2.socket.wait(v=>v.canStart,"all confirmations");
  await api(owner,"/api/auth/logout",{});
  // An ordinary guest is not bound to their signed-in account.
  await live(null,{action:"ticket",...guests[0].seat},"pending");
  await live(null,{action:"confirm",...guests[0].seat,revision:full.revision});
  await manage(other,otherTour.id,{op:"delete",confirmed:true});
  await live(null,{action:"ticket",...guests[0].seat},failure);
  await manage(other,otherTour.id,undefined,404);
  assert.equal(await db.prepare("SELECT count(*) n FROM tournament_rooms").first("n"),0);
  assert.equal(await db.prepare("SELECT count(*) n FROM tournaments").first("n"),1);
  const fresh = await account(owner.id);
  await api(fresh,"/api/auth/account",{} ,200,"DELETE");
  for(let n=0;n<100 && await db.prepare("SELECT count(*) n FROM tournament_erasures").first("n");n++) await delay(30);
  for(const table of ["tournaments","tournament_matches","tournament_rooms","tournament_erasures","tournament_connections","tournament_revocations"]) {
    assert.equal(await db.prepare("SELECT count(*) AS n FROM "+table).first("n"),0,table);
  }
  for (const g of guests) g.socket.check();
  console.log("Guest room, owner withdrawal, deletion while open and durable notice cleanup verified");
} finally { await f.dispose(); }
