import assert from "node:assert/strict";
import { button, checkWidth, competition, typeRound, until } from "./tournament-match.mjs";

const count = Number(process.env.LIVE_TEAMS ?? 2);
const size = Number(process.env.LIVE_LEGS ?? 2);
const teams =
  count === 2
    ? ["blue", "white"]
    : ["white", "blue", "red", "green", "orange", "purple", "aqua", "pink", "gold", "black"].slice(0, count);
const dual = process.env.LIVE_HOST_PLAYER !== "0";
assert.ok(Number.isInteger(count) && Number.isInteger(size) && count >= 2 && size >= 2 && count * size <= 20);
const live = new Set();
await competition(
  {
    mode: "relay",
    dual,
    players: count * size,
    async configure(page) {
      await page.locator('select[name="teamCount"]').selectOption(String(count));
      await page.locator('select[name="teamSize"]').selectOption(String(size));
    },
    async choose(page, i) {
      await page.locator('select[name="team"]').selectOption(teams[i % count]);
      await page.locator('select[name="leg"]').selectOption(String(1 + Math.floor(i / count)));
    },
    watch(v, c, errors) {
      if (!v.race) return;
      const me = v.roster.find((p) => (v.role === "director" ? p.organizer : p.self));
      if (me && me.leg === v.race.leg && v.phase === "playing" && v.race.watch) errors.add("own leg visible");
      if (me && me.leg > v.race.leg && v.game?.words) errors.add("early words");
      const board = v.race.watch?.board;
      if (board?.phase === "live" && board.second >= 2) live.add(board.leg);
      if (v.race.watch?.rows.some((p) => me && (p.leg !== me.leg || v.role === "director")))
        errors.add("other runner records");
      if (board?.phase === "final") errors.add("unpublished relay totals");
    },
  },
  async ({ field, host, current }) => {
    let start;
    for (let leg = 1; leg <= size; leg++) {
      const active = field.slice((leg - 1) * count, leg * count);
      await Promise.all(active.map(async ({ page }, i) => {
        const notice = page.locator('[data-relay-notice="full"]');
        await notice.waitFor({ timeout: 75000 });
        assert.match(await notice.innerText(), leg === 1 ? /あなたがトップバッターです/ : /次はあなたの番です/);
        assert.ok((await notice.innerText()).includes("第" + leg + "区"));
        if (i === 0) {
          await page.keyboard.press("Escape");
          await page.locator('[data-relay-notice="bar"]').waitFor();
        }
      }));
      await until(() => active.every((c) => c.player?.game?.words), "running leg " + leg, 75000);
      const signal = active[0].player.game.startsAt;
      if (leg === 1) start = signal;
      assert.equal(signal, start + (leg - 1) * 63000);
      assert.ok(active.every((c) => c.player.game.startsAt === signal));
      await typeRound(active, (i) => i + 2);
      await until(() => live.has(leg), "synchronized samples for leg " + leg);
      assert.equal((await current()).result, null);
      await checkWidth([host, ...field], "relay leg " + leg);
      if (leg === 1) {
        // A reload restores a waiting seat, but the new document must
        // explicitly prepare before its leg. The first leg keeps running.
        const next = field[count];
        const seat = next.player.roster.find((p) => p.self).seatNumber;
        await next.page.reload();
        const prepare = button(next.page, "この画面で準備する");
        await prepare.waitFor();
        assert.equal(next.player.roster.find((p) => p.self).seatNumber, seat);
        assert.ok(!next.player.game);
        await prepare.click();
        await until(
          () => host.director.roster.some((p) => p.seatNumber === seat && p.confirmed),
          "re-prepared runner",
        );
        assert.equal(host.director.race.leg, 1);
      }
      if (leg === 1 && !dual && count > 2) {
        await host.page.locator("select[name=relayFocus]").selectOption(teams.at(-1));
        await until(() => host.director.race?.watch?.board.focus?.team === teams.at(-1), "director focus");
      }
      console.log("Verified relay leg", leg, "of", size, "with", count, "teams");
    }
    await until(() => host.director.phase === "published", "relay finish", 75000);
    for (const client of field) {
      await until(() => client.player.phase === "published", "runner finish");
      const { players } = client.player.result;
      assert.equal(players.length, count);
      const self = client.player.roster.find((p) => p.self);
      assert.ok(players.every((p) => p.leg === self.leg));
    }
    return (result) => {
      assert.equal(result.players.length, count * size);
      assert.equal(result.outcome, count === 2 ? "white" : "ranked");
      teams.forEach((team, i) => {
        assert.equal(result.values[team], (i + 2) * 10 * size);
        if (count > 2) assert.equal(result.ranks[team], count - i);
      });
    };
  },
);
