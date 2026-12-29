import assert from "node:assert/strict";
import { checkCupScores, checkMatchClock } from "./exchange-browser.mjs";
import { button, checkWidth, click, competition, typeRound, until } from "./tournament-match.mjs";

const size = Number(process.env.LIVE_PLAYERS ?? 4);
const dual = process.env.LIVE_HOST_PLAYER !== "0";
const decline = process.env.CUP_DECLINE === "1";
const count = Math.log2(size);
assert.ok([4, 8, 16].includes(size));
await competition(
  {
    mode: "cup",
    dual,
    players: size,
    loginRequired: process.env.LIVE_LOGIN === "1",
    async configure(page) {
      await page.locator('select[name="size"]').selectOption(String(size));
      await page.locator('input[name="replySeconds"]').fill("60");
      assert.equal(await page.locator('select[name="teamSize"]').count(), 0);
    },
    async choose(page) {
      assert.equal(await page.locator('select[name="team"]').count(), 0);
    },
    watch(v, c, errors) {
      if (v.roster.some((p) => p.team || p.leg)) errors.add("team on individual roster");
      if (dual && v.role === "director" && (v.cup?.players?.length || v.result?.players))
        errors.add("dual director saw scores");
      if (v.cup?.ranks) errors.add("unpublished ranks");
      const cup = v.cup?.current;
      if (v.role === "player" && v.phase === "playing" && cup) {
        const i = cup.slots.indexOf(v.cup.me);
        if ((i < 0 || !cup.slots[i ^ 1]) && v.game) errors.add("game issued without a pair");
      }
    },
  },
  async ({ host, field, current, before }) => {
    assert.equal(new Set(before.cup.current.slots).size, size);
    let game;
    for (let round = 1; round <= count; round++) {
      if (round > 1) {
        await until(
          () => field.every((c) => c.player.phase === "break" && c.player.cup.current.number === round),
          "break " + round,
          75000,
        );
        await until(() => host.director.phase === "break", "director break");
        await checkWidth([host, ...field], "cup break " + round);
        const previous = host.director.cup.rounds.at(-1);
        assert.ok(previous.outcomes.every((o) => o.startsWith("draw-")));
        assert.equal((await current()).result, null);
        if (round === 2) {
          // A new document must restore the same seat, prepare a fresh input
          // and keep the previous tie picks and the original deadline.
          const client = field.at(-1);
          const deadline = client.player.cup.current.replyBy;
          await client.page.reload();
          await button(client.page, "次も参加する").waitFor();
          assert.deepEqual(client.player.cup.rounds.at(-1), previous);
          assert.equal(client.player.cup.current.replyBy, deadline);
        }
        for (const [i, c] of field.entries()) {
          await click(c.page, decline && round === count && i !== 0 ? "辞退する" : "次も参加する");
        }
        await until(() => host.director.canStart, "all answers");
        await click(host.page, "第" + round + "回を始める");
        if (decline && round === count) break;
      }
      await until(
        () => field.every((c) => c.player?.game?.words && c.player?.game.roundId !== game),
        "typing " + round,
      );
      game = field[0].player.game.roundId;
      assert.ok(field.every((c) => c.player.game.roundId === game));
      await typeRound(field, () => 2);
      await checkMatchClock(host.page, dual);
      console.log("Verified cup draw and inputs", round, "of", count);
    }
    await until(() => host.director.phase === "published", "cup finish", 75000);
    await host.page.getByText(decline ? "打鍵杯の結果" : "同時優勝", { exact: true }).waitFor();
    assert.equal(await host.page.locator("[data-cup-rank]").count(), size);
    await until(() => field.every((c) => c.player.phase === "published"), "player finish");
    const client = field[1];
    const sheet = client.page.locator(".cup-board details").filter({ hasText: "第1回の個人得点" });
    await sheet.locator("summary").click();
    const { rounds, players } = client.player.result;
    await checkCupScores(sheet, rounds[0], players.filter(p => p.round === 1));
    assert.equal(await client.page.locator(".cup-draw .score-bars, .cup-places .score-bars").count(), 0);
    await checkWidth([client], "cup individual scores");
    if (decline) assert.ok(field.every((c) => c.player.result.players.every((p) => p.round < count)));
    return (result) => {
      assert.equal(result.rounds.length, count);
      assert.equal(result.players.length, size * count);
      if (decline) {
        assert.deepEqual(result.ranks.flat(), ["選手1"]);
        assert.equal(result.players.filter((p) => p.status === "bye").length, 1);
      } else {
        assert.equal(result.ranks[0].length, 2);
        assert.equal(new Set(result.ranks.flat()).size, size);
        assert.ok(result.players.every((p) => p.score === 20));
      }
    };
  },
);
