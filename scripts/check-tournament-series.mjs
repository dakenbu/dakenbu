import assert from "node:assert/strict";
import { checkMatchClock } from "./exchange-browser.mjs";
import { button, checkWidth, click, competition, typeRound, until } from "./tournament-match.mjs";

const dual = process.env.LIVE_HOST_PLAYER !== "0";
const players = Number(process.env.LIVE_PLAYERS ?? 4);
const size = players / 2;
assert.ok(Number.isInteger(size) && size >= 2 && size <= 10);
const team = (i) => (i < size ? "blue" : "white");
// The first pair on each team decides the outcome. Extra players
// contribute one correct key per round without changing either award.
function points(round, i) {
  if (i % size >= 2) return 1;
  if (i < size) return round === 2 ? 1 : 3;
  return round === 2 ? 5 : 2;
}
await competition(
  {
    mode: "series",
    players,
    dual,
    loginRequired: true,
    async configure(page) {
      await page.locator('select[name="teamSize"]').selectOption(String(size));
    },
    async choose(page, index) {
      await page.locator('select[name="team"]').selectOption(team(index));
    },
    watch(v, c, errors) {
      if (v.series?.awards || v.series?.rounds?.length > 2) errors.add("unpublished awards");
      if (dual && v.role === "director" && (v.series?.players.length || v.result?.players))
        errors.add("dual director saw rows");
      if (v.phase === "break" && v.game) errors.add("prompts during rest");
    },
  },
  async ({ field, host, current }) => {
    let previousId, previousEnd;
    for (let i = 0; i < 3; i++) {
      if (i) {
        await until(
          () => field.every((c) => c.player?.phase === "break" && c.player.series.rounds.length === i),
          "break " + i,
          80000,
        );
        await until(() => host.director.phase === "break", "director break");
        await checkWidth([host, ...field], "series rest " + i);
        assert.equal(host.director.series.rounds[i - 1].outcome, "blue");
        assert.equal((await current()).result, null);
        const resumeAt = host.director.series.resumeAt;
        assert.ok(resumeAt >= previousEnd + 299900, "five minutes after the preceding result");
        if (i === 1) {
          const last = field.at(-1);
          await last.page.reload();
          await button(last.page, "次も参加する").waitFor();
          assert.equal(last.player.series.resumeAt, resumeAt);
        }
        for (const c of field) await click(c.page, "次も参加する");
        await until(() => host.director.roster.every((p) => p.confirmed), "everyone prepared");
        const name = "第" + (i + 1) + "戦を始める";
        assert.ok(await button(host.page, name).isDisabled());
        assert.ok(!host.director.canStart);
        console.log("Verified game", i, "and entered the five-minute rest");
        await until(() => host.director.canStart, "rest " + i, 320000);
        assert.ok(Date.now() + 100 >= resumeAt, "rest shortened");
        await click(host.page, name);
      }
      await until(
        () => field.every((c) => c.player?.game?.words && c.player.game.roundId !== previousId),
        "game " + (i + 1),
      );
      previousId = field[0].player.game.roundId;
      previousEnd = field[0].player.game.endsAt;
      assert.ok(field.every((c) => c.player.game.roundId === previousId));
      await typeRound(field, (j) => points(i, j));
      await checkMatchClock(host.page, dual);
      console.log("Verified typing window", i + 1, "of 3");
    }
    await until(() => host.director.phase === "published", "series finish", 80000);
    await host.page.getByText("3戦マッチの結果", { exact: true }).first().waitFor();
    assert.equal(await host.page.locator("[data-series-award=mvp]").count(), 2);
    assert.equal(await host.page.locator("[data-series-award=comeback]").count(), 2);
    return (result) => {
      assert.deepEqual(
        result.rounds.map((r) => r.outcome),
        ["blue", "blue", "white"],
      );
      assert.equal(result.outcome, "white");
      const extra = (size - 2) * 30;
      assert.deepEqual(result.values, { blue: 140 + extra, white: 180 + extra });
      assert.deepEqual(
        result.awards.mvps.map((p) => p.total),
        [90, 90],
      );
      assert.deepEqual(
        result.awards.comebacks.map((p) => p.improvement),
        [30, 30],
      );
      assert.equal(result.players.length, players * 3);
      for (let round = 1; round <= 3; round++) {
        const rows = result.players.filter((p) => p.round === round);
        assert.equal(rows.length, players);
        for (let i = 0; i < players; i++) {
          const player = rows.find((row) => row.name === "選手" + (i + 1));
          assert.equal(player?.team, team(i));
          assert.equal(player.status, "accepted");
          assert.equal(player.score, points(round - 1, i) * 10);
        }
      }
    };
  },
);
