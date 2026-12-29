import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { signSessionToken } from "../src/worker/lib/crypto.ts";
import { matchExample, tournamentExample } from "../src/shared/tournament/examples.ts";
import { localWorker, migrateTestDatabase, name, sessionSecret } from "./local-worker.mjs";

// Playwright includes the complete request headers on a failed route
// fetch. Never pass them to the test reporter, even for a disposable login.
export async function readLocalResponse(route) {
  try { return await route.fetch(); }
  catch { throw new Error("Local test request did not complete"); }
}

// A navigation error can contain the invite fragment or verification code.
export async function visitPrivatePage(page, url) {
  try { await page.goto(url); }
  catch { throw new Error("Local test navigation did not complete"); }
}

// An isolated Worker, D1, quota, room and ledger per run. Tokens, raw
// requests, responses and error paths must never be printed by the test.
export async function fixture(moduleWrapper) {
  const mf = localWorker({ moduleWrapper });
  const sockets = new Set();
  const dispose = async () => {
    for (const s of sockets) s.close();
    await mf.dispose();
  };
  try {
    const { origin } = await mf.ready;
    const db = await mf.getD1Database("DB", name);
    await migrateTestDatabase(db);
    const base = origin + "/api/tournaments";

    async function account(id = randomUUID()) {
      await db.prepare("INSERT OR IGNORE INTO users(id,email,name,created_at) VALUES(?,?,?,?)")
        .bind(id, id+"@example.invalid", "打鍵選手", Date.now()).run();
      const token = await signSessionToken({ uid: id, sid: randomUUID(), exp: Date.now() + 3_600_000 }, sessionSecret);
      return { id, cookie: "dakenbu_session="+token, token };
    }

    const api = async (actor, suffix, body, expected = 200, method = body === undefined ? "GET" : "POST") => {
      const headers = { Origin: origin, "Content-Type": "application/json" };
      if (actor) headers.Cookie = actor.cookie;
      const url = suffix.startsWith("/api/auth/") ? origin + suffix : base + suffix;
      const response = await mf.dispatchFetch(url, { method, headers, body: JSON.stringify(body) });
      if (expected !== undefined && expected !== null) {
        assert.equal(response.status, expected, (body?.action || body?.op || method)+" HTTP "+response.status);
      }
      if (!suffix.startsWith("/api/auth/")) {
        assert.equal(response.headers.get("Cache-Control"), "no-store");
        assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
        assert.equal(response.headers.get("X-Frame-Options"), "DENY");
      }
      return await response.json();
    };

    async function manage(actor, id = "", input, code) {
      const body = !id && input !== undefined ? { expectedUserId: actor?.id, input } : input;
      const data = await api(actor, id ? "/" + id : "", body, code);
      return data.tournament ?? data;
    }

    async function live(actor, body, expected = "ok") {
      const data = await api(actor, "/live", body, null);
      const accepted = Array.isArray(expected) ? expected : [expected];
      assert.ok(accepted.includes(data.status),
        body.action+" unexpected "+(data.status ?? "error")+" "+(data.reason ?? "")+" expected "+accepted.join("/"));
      return data;
    }

    // Only seed the host. All other accounts remain ordinary players.
    async function allowOrganizer(owner) {
      await db.prepare(`INSERT INTO tournament_organizers(user_id,application_id,status,requested_at,decided_at)
        VALUES(?,?,'approved',?,?) ON CONFLICT(user_id) DO NOTHING`)
        .bind(owner.id, randomUUID(), Date.now(), Date.now()).run();
    }

    async function plan(owner, { loginRequired = false, passcodeRequired = false, count = 1, teamSize = 2 } = {}) {
      await allowOrganizer(owner);
      let t = await manage(owner, "", { ...tournamentExample, loginRequired });
      for (let i = 1; i <= count; i++) {
        t = await manage(owner,t.id,{op:"add", listVersion:t.listVersion,
          input:{ ...matchExample, config:{ ...matchExample.config, teamSize }, name:"第"+i+"試合", passcodeRequired }});
      }
      return t;
    }

    async function connect(actor, credential) {
      const { ticket } = await live(actor,{ ...credential, action:"ticket" },"ticket");
      const headers = { Origin: origin, Upgrade: "websocket" };
      if (actor) headers.Cookie = actor.cookie;
      const res = await mf.dispatchFetch(base + "/live/"+credential.tournamentId+"/socket",{headers});
      assert.equal(res.status,101);
      const ws = res.webSocket;
      sockets.add(ws);
      let view, closed = false, lastSequence = 0, violated = false;
      const heartbeat = setInterval(()=>{
        if (ws.readyState === 1) ws.send(JSON.stringify({type:"ping",sent:Date.now()}));
      },5000);
      const stop = () => { closed=true; clearInterval(heartbeat); sockets.delete(ws); };
      ws.addEventListener("close", stop);
      ws.addEventListener("error", stop);
      ws.addEventListener("message",event=>{
        const data = JSON.parse(event.data);
        if (data.type !== "state") return;
        if (data.sequence <= lastSequence) violated = true;
        lastSequence = data.sequence;
        view = data.view;
        const fields = JSON.stringify(view);
        if (["controlProof","inputProof","screenProof","proofHash","userId","loginKey","recoveryKey","passcodeHash","returnProof","wordLogs","operationId"]
          .some(key => fields.includes('"'+key+'":'))) violated = true;
        if (view.role === "player" && ("invite" in view || view.roster.some(p => "affiliation" in p))) violated = true;
      });
      ws.accept();
      ws.send(JSON.stringify({type:"auth",ticket}));
      const wait = async (predicate, hint, timeout = 6000) => {
        const start = Date.now();
        while (Date.now()-start<timeout) {
          if (violated) throw new Error("WebSocket revealed a forbidden field or reordered updates");
          if (view && predicate(view)) return view;
          if (closed) throw new Error("Socket closed before "+hint);
          await delay(20);
        }
        throw new Error("Timed out waiting for "+hint);
      };
      const initial = await wait(()=>true,"first state");
      assert.equal(initial.role,credential.role);
      return { wait, ws, get view() {return view;}, get closed(){return closed;},
        check() {assert.equal(violated,false);}, close(){ws.close(); stop();} };
    }

    async function open(owner, tournament, index = 0, passcode) {
      const input = opening(tournament,index,passcode);
      const response = await live(owner,input,"opened");
      const auth = director(response,input.controlProof);
      const socket = await connect(owner,auth);
      assert.ok(socket.view.invite);
      return {auth,socket,input};
    }

    return { mf, origin, db, account, api, manage, live, allowOrganizer, plan, connect, open, dispose };
  } catch(error) {
    await dispose();
    throw error;
  }
}

export function opening(tournament, index = 0, passcode) {
  const match = tournament.matches[index];
  return { action:"open",tournamentId:tournament.id,matchId:match.id,confirmed:true,
    tournamentVersion:tournament.version,matchVersion:match.version,generation:tournament.generation,
    operationId:randomUUID(),controlProof:randomUUID(),passcode };
}

export const scope = ({tournamentId,matchId,generation})=>({tournamentId,matchId,generation});

export function director(reply, controlProof) {
  return { ...scope(reply), role:"director", controlProof, controlGeneration:reply.controlGeneration };
}

export function player(reply, screenProof, returnProof) {
  return { ...scope(reply), role:"player", seatNumber:reply.seatNumber, seatVersion:reply.seatVersion, screenProof, returnProof };
}

export async function apply(f, actor, invite, n, {self,passcode} = {}) {
  const screenProof = randomUUID(), returnProof = randomUUID();
  const entry = await f.live(actor,self ? {action:"self",...self,screenProof} :
    {action:"invite",invite,screenProof},"admitted");
  const admission = { ...scope(entry),receipt:entry.receipt,screenProof };
  const { info } = await f.live(actor,{action:"info",...admission},"info");
  assert.ok(info.viewUntil>info.startBy && info.eraseBy === info.viewUntil+86_400_000);
  assert.ok(!("roster" in info) && !("result" in info));
  const cmd = { ...admission,action:"apply",operationId:randomUUID(),returnProof,noticeVersion:info.noticeVersion,
    accepted:true,team:n%2?"white":"blue",name:"選手"+(n+1),affiliation:"申告"+(n+1),passcode };
  const result = await f.live(actor,cmd,"seated");
  const seat = player(result,screenProof,returnProof);
  const socket = await f.connect(actor,seat);
  return { actor, seat, socket, cmd };
}
