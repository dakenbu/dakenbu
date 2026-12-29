// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { TOURNAMENT_NOTICE_VERSION, type MatchConfig } from "../../shared/tournament";
import { matchExample, scopeExample, tournamentExample } from "../../shared/tournament/examples";
import { Application } from "./Application";
import * as transport from "./transport";
import { formatJst } from "./parts";
import { useTournamentSession } from "./use-session";
import { useOperation } from "./use-operation";

const cases: [MatchConfig, string[]][] = [
  [{ mode:"total", teamSize:2, signupMinutes:60 }, ["青と白", "同時に60秒", "全員の得点", "チームの合計得点と勝敗"]],
  [{ mode:"wins", teamSize:2, signupMinutes:60 }, ["青と白", "同時に60秒", "全員が名簿を確認", "抽選", "勝った組の数", "各組の判定"]],
  ...([2, 3] as const).map((teamCount): [MatchConfig, string[]] => [
    { mode:"relay", teamSize:2, teamCount, signupMinutes:60 },
    [
      "打順を選", "1人60秒", "3秒で交代",
      "第2区以降の選手も含め、全員が名簿を確認して準備を済ませ、接続を保った状態で、進行役が開始ボタンを押します",
      "開始ボタンが押される前に再読み込みや切断があった場合は、もう一度名簿を確認して準備してください",
      "第1区の選手は、開始の合図の時点でも準備と接続が必要です",
      "開始ボタンが押された後も、第2区以降の選手は接続を保ってください",
      "通信が切れても、元の入力画面に戻って準備済みなら、そのまま待てます",
      "再読み込みなどで準備が解除されたら、直前の区間が終わる前にもう一度準備してください",
      "直前の区間が終わる時点で準備と接続がそろわないと欠場です",
      "打てるのは出番が決まったときの入力画面だけです",
      "カウントダウン", "速報", "各区間の得点と提出状況、累計、勝敗や順位を保存",
      "個人得点表を見られるのは進行専任の運営者とその区間の出場者", "閉室後は運営者だけが閲覧",
    ],
  ]),
  [{ mode:"cup", size:4, signupMinutes:60, replySeconds:30 }, ["1対1", "60秒", "同順位", "締切前", "締切時に準備と接続", "運営者が開始ボタンを押す前にもう一度準備", "合図の時点でも準備と接続", "空席は詰めません", "最終順位"]],
  [{ mode:"series", teamSize:2, signupMinutes:60 }, ["60秒ずつ3戦", "各5分", "返答と準備", "MVPと殊勲賞"]],
];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(cases)("shows the rules and record notice before consent for %j", async (config, rules) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(transport, "live").mockResolvedValue({status:"info", info:{
    ...scopeExample, tournament:{...tournamentExample, loginRequired:false}, match:{...matchExample, config},
    noticeVersion:TOURNAMENT_NOTICE_VERSION, startBy:1000, viewUntil:2000, eraseBy:86402000,
  }});
  vi.spyOn(transport, "tournamentSession").mockResolvedValue({userId:"owner", sessionId:"session"});
  const proof = {...scopeExample, receipt:"receipt", screenProof:"screen"};
  function Entry({self}: {self:boolean}) {
    const operation = useOperation();
    const identity = useTournamentSession(self, "owner");
    return createElement(Application, {proof, identity:self ? identity : undefined, organizer:self ? operation : undefined, onSeated:vi.fn()});
  }
  for (const self of [false, true]) {
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(Entry, {self})));
      const consent = host.querySelector('input[type="checkbox"]');
      expect(consent?.parentElement?.textContent).toContain("記録の保存・閲覧に同意します");
      const before = document.createRange();
      before.setStart(host, 0);
      before.setEndBefore(consent!);
      const notice = before.toString();
      expect(notice).toContain(`閲覧は${formatJst(2000)}まで、消去は${formatJst(86402000)}まで`);
      expect(notice).toContain("閲覧期限から24時間以内に消去します");
      expect(notice).toContain("障害で消去を確認できない間は、再確認に必要な大会の識別情報が残り、消去期限に間に合わない場合があります");
      expect(notice).toContain("その場合も閲覧期限後は記録を見られません");
      if (config.mode === "relay") {
        expect(notice).not.toContain("接続が切れたりしたら、直前の区間が終わる前にもう一度準備");
        expect(notice).not.toContain("第1区は開始の合図までに");
        expect(notice).not.toContain("合図の時点でも全員");
      }
      for (const phrase of [...rules, self ? "ログインが必要" : "ゲストとして参加", "表示名", "閉室", "閲覧は", "消去は", "退会", "削除のご相談", "ご連絡"]) {
        expect(notice).toContain(phrase);
      }
      expect(!!host.querySelector('select[name="leg"]')).toBe(config.mode === "relay");
      expect(!!host.querySelector('select[name="team"]')).toBe(config.mode !== "cup");
    } finally {
      await act(async () => root.unmount());
    }
  }
});
