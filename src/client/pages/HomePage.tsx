import { ArrowRight, Bell, Brain, Keyboard, ShieldCheck, Sparkles, Trophy, Users } from "lucide-react";
import type { AuthUser } from "../../shared/types";
import { Link } from "../lib/router";

interface HomePageProps {
  user: AuthUser | null;
}

export function HomePage({ user }: HomePageProps) {
  return (
    <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-20">
      {/* Hero */}
      <div className="mx-auto max-w-3xl text-center">
        <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-4 py-1.5 text-xs font-semibold text-indigo-300">
          <Sparkles className="h-3.5 w-3.5 text-cyan-400" />
          <span>大学研究室・開発チームのためのタイピング競技プラットフォーム</span>
        </div>

        <h1 className="text-4xl font-black tracking-tight text-white sm:text-6xl leading-[1.15]">
          研究室のタイピングを、
          <br />
          <span className="bg-gradient-to-r from-indigo-400 via-cyan-300 to-emerald-300 bg-clip-text text-transparent">
            Slackで盛り上がる競技
          </span>
          に。
        </h1>

        <p className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-slate-400 sm:text-lg">
          招待URLを貼るだけで学生・メンバーが即参加。AIで作った専門用語パックをコピペ登録し、
          王座交代や自己ベスト更新、週次ダイジェストを Slack / Discord に自動通知します。
        </p>

        <div className="mt-9 flex flex-wrap items-center justify-center gap-4">
          <Link
            to={user ? "/dashboard" : "/login"}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 px-7 py-3.5 text-base font-bold text-slate-950 shadow-lg shadow-indigo-500/25 transition hover:brightness-110"
          >
            <span>{user ? "管理画面を開く" : "無料でルームを作成する"}</span>
            <ArrowRight className="h-4.5 w-4.5" />
          </Link>
          <Link
            to="/demo"
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-6 py-3.5 text-base font-semibold text-slate-200 transition hover:border-slate-600 hover:bg-slate-800"
          >
            <Keyboard className="h-4.5 w-4.5 text-cyan-400" />
            <span>登録なしでお試しプレイ</span>
          </Link>
        </div>
      </div>

      {/* Feature Grid */}
      <div className="mt-20 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
          <div className="mb-4 inline-flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-400">
            <Bell className="h-5 w-5" />
          </div>
          <h3 className="text-lg font-bold text-white">通知疲れしない Slack / Discord 連携</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-400">
            全プレイではなく「王座交代」「自己ベスト大幅更新（1日1回クールダウン付）」「新パック追加」「週次ダイジェスト」だけを厳選通知。
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
          <div className="mb-4 inline-flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-400">
            <Brain className="h-5 w-5" />
          </div>
          <h3 className="text-lg font-bold text-white">AI専門用語集をワンクリック取込</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-400">
            管理画面のプロンプトをChatGPT/Geminiに貼って出力をコピペするだけ。研究室の専門用語や論文表現を1行解説つきでタイピング教材化。
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
          <div className="mb-4 inline-flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
            <Trophy className="h-5 w-5" />
          </div>
          <h3 className="text-lg font-bold text-white">初心者が萎えない競技設計</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-400">
            毎週月曜リセットの週間ランキングに加え、「今週の成長賞（伸び幅TOP）」「ルーム全員の累計打鍵数」で誰でも主役になれます。
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
          <div className="mb-4 inline-flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-400">
            <Users className="h-5 w-5" />
          </div>
          <h3 className="text-lg font-bold text-white">ブラウザ拡張不要・URLだけで即開始</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-400">
            学生は招待リンクを開いてニックネームを入れるだけで即スタート。ログイン不要で導入の摩擦をゼロにしました。
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
          <div className="mb-4 inline-flex h-10 w-10 items-center justify-center rounded-xl bg-fuchsia-500/15 text-fuchsia-400">
            <Keyboard className="h-5 w-5" />
          </div>
          <h3 className="text-lg font-bold text-white">妥協のない日本語＋英数字判定</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-400">
            <code className="text-slate-300">shi/si</code>・<code className="text-slate-300">tsu/tu</code>・<code className="text-slate-300">n/nn</code> の揺れ吸収に加え、<code className="text-slate-300">API連携</code> のような英数字混在ワードもノンストレスで打てます。
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-6">
          <div className="mb-4 inline-flex h-10 w-10 items-center justify-center rounded-xl bg-rose-500/15 text-rose-400">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <h3 className="text-lg font-bold text-white">安全な暗号化＆スコア検証</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-400">
            Webhook URLはサーバー側でAES-256-GCM暗号化保存＆SSRF制限。スコアもセッション単位でサーバー検証し改ざんを防止します。
          </p>
        </div>
      </div>
    </div>
  );
}
