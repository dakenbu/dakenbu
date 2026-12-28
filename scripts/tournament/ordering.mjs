// Exercise the browser's real status commands against a built Worker.
// Deliver the inquiry first, without a request that has already succeeded.
// A negative answer is final: the old POST must no longer take effect.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { statusCommand } from "../../src/client/tournament/transport.ts";
import { apply, fixture, opening, scope } from "../check-tournament-helpers.mjs";

test("元の操作を追い越した成否照会は、遅れて届く要求を無効にする", async t => {
  const f = await fixture();
  t.after(() => f.dispose());
  const owner = await f.account();
  const next = await f.account(owner.id);
  const guest = await f.account();
  const tournament = await f.plan(owner, {loginRequired:true});
  const read = () => f.manage(owner,tournament.id);
  const rejected = ["closed","denied"];
  async function overtake(user, command) {
    const inquiry = statusCommand(command);
    assert.ok(inquiry);
    assert.ok(!("passcode" in inquiry) && !("name" in inquiry));
    await f.live(user,inquiry,rejected);
    await f.live(user,command,rejected);
  }

  await overtake(owner,opening(tournament));
  const draft = await read();
  assert.equal(draft.currentMatch,null);
  assert.equal(draft.openedAt,null);
  const {socket,auth} = await f.open(owner,draft);
  const match = async () => (await read()).matches[0];
  const invite = socket.view.invite;
  const screenProof = randomUUID();
  const exchange = await f.live(null,{action:"invite",invite,screenProof},"login");
  const transfer = {action:"exchange",operationId:randomUUID(),exchange:exchange.exchange,screenProof};
  await f.live(guest,{...transfer,action:"exchange-status"},rejected);
  await f.live(guest,transfer,rejected);

  const other = randomUUID();
  const ticket = await f.live(guest,{action:"invite",invite,screenProof:other},"admitted");
  const receipt = {...scope(ticket),receipt:ticket.receipt,screenProof:other};
  const {info} = await f.live(guest,{...receipt,action:"info"},"info");
  await overtake(guest,{...receipt, action:"apply",operationId:randomUUID(),returnProof:randomUUID(),
    accepted:true,team:"blue",name:"選手",noticeVersion:info.noticeVersion});
  await overtake(next,{...scope(auth),action:"takeover",controlGeneration:auth.controlGeneration,
    controlProof:randomUUID(),operationId:randomUUID()});
  assert.equal((await match()).controlGeneration,auth.controlGeneration);
  await overtake(owner,{...auth,action:"close",operationId:randomUUID(),phase:"lobby"});
  assert.equal((await match()).phase,"lobby");
  assert.equal(socket.view.roster.length,0);
  // An unrelated fresh request can succeed. Losing the old response must
  // never prevent someone from joining, starting, or closing deliberately.
  const players = [];
  for (let i=0;i<4;i++) players.push(await apply(f,i ? await f.account() : guest,invite,i));
  const {revision} = await socket.wait(v=>v.roster.length===4 && v.roster.every(p=>p.connected),"new roster");
  await f.live(owner,{...auth,action:"confirm",revision});
  for (const {actor,seat} of players) {
    const confirm = {...seat,action:"confirm",revision,inputProof:randomUUID()};
    await f.live(actor,confirm);
    await f.live(actor,confirm);
    await f.live(actor,{...confirm,inputProof:randomUUID()},"denied");
  }
  await socket.wait(v=>v.canStart,"all ready");
  await overtake(owner,{...auth,action:"start",revision,operationId:randomUUID()});
  assert.equal((await match()).phase,"lobby");
  await f.live(owner,{...auth,action:"close",operationId:randomUUID(),phase:"published"},"denied");
  await f.live(owner,{...auth,action:"close",operationId:randomUUID(),phase:"lobby"},"closed");
  const closed = await match();
  assert.equal(closed.outcome,"cancelled");
  assert.equal(closed.result,null);
});
