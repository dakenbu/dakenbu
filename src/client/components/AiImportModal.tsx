import { AlertCircle, Check, Copy, Sparkles, X } from "lucide-react";
import { useMemo, useState } from "react";
import { generateAiWordListPrompt, parseWordListText } from "../../shared/csv-import";

export interface ImportedWord {
  display: string;
  reading: string;
  hint: string;
}

interface AiImportModalProps {
  onClose: () => void;
  onImport: (words: ImportedWord[]) => void;
}

const SAMPLE_PASTE = `勾配降下法,こうばいこうかほう,損失関数を最小化する最適化手法
過学習を防ぐ,かがくしゅうをふせぐ,汎化性能を高める重要課題
API連携,apiれんけい,外部サービスとデータ通信する仕組み
アブレーション研究,あぶれーしょんけんきゅう,要素を除いて寄与度を測る実験`;

export function AiImportModal({ onClose, onImport }: AiImportModalProps) {
  const [topic, setTopic] = useState("機械学習・データサイエンス研究室の基本用語");
  const [count, setCount] = useState(30);
  const [copied, setCopied] = useState(false);
  const [rawText, setRawText] = useState("");

  const prompt = useMemo(() => generateAiWordListPrompt(topic, count), [topic, count]);
  const parsed = useMemo(() => parseWordListText(rawText), [rawText]);

  const handleCopyPrompt = async () => {
    await navigator.clipboard.writeText(prompt);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const handleConfirm = () => {
    const validWords: ImportedWord[] = parsed.items
      .filter((it) => !it.error)
      .map((it) => ({
        display: it.display,
        reading: it.reading,
        hint: it.hint,
      }));
    if (validWords.length === 0) return;
    onImport(validWords);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-cyan-400" />
            <h3 className="text-lg font-bold text-white">AIで生成した単語リストを一括インポート</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="space-y-5 overflow-y-auto p-6">
          {/* Step 1: Copy prompt for ChatGPT / Gemini / Claude */}
          <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/25 p-4">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-indigo-300">
                STEP 1. プロンプトをコピーしてお好みのAIに貼る
              </span>
              <button
                type="button"
                onClick={() => void handleCopyPrompt()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500 cursor-pointer"
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? "コピーしました！" : "プロンプトをコピー"}</span>
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-4">
              <input
                type="text"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="研究室のテーマや専門分野"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none sm:col-span-3"
              />
              <select
                value={count}
                onChange={(e) => setCount(Number(e.target.value))}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
              >
                <option value={20}>20問</option>
                <option value={30}>30問</option>
                <option value={50}>50問</option>
              </select>
            </div>

            <pre className="mt-3 max-h-28 overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-950/80 p-3 font-mono text-[11px] leading-relaxed text-slate-300">
              {prompt}
            </pre>
          </div>

          {/* Step 2: Paste output */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-300">
                STEP 2. AIの出力（CSV / TSV / Markdown表）をそのまま貼り付け
              </label>
              <button
                type="button"
                onClick={() => setRawText(SAMPLE_PASTE)}
                className="text-xs font-medium text-cyan-400 hover:underline cursor-pointer"
              >
                サンプルを挿入
              </button>
            </div>
            <textarea
              rows={6}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder={"表示テキスト,よみがな,ひとこと解説(任意)\n例: 勾配降下法,こうばいこうかほう,損失関数を最小化する手法"}
              className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          {/* Step 3: Live validation preview */}
          {parsed.items.length > 0 && (
            <div>
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-300">
                  解析プレビュー：
                  <strong className="ml-1 text-emerald-400">有効 {parsed.validCount} 問</strong>
                  {parsed.errorCount > 0 && (
                    <strong className="ml-2 text-rose-400">エラー {parsed.errorCount} 行（取込対象外）</strong>
                  )}
                </span>
                <span className="text-slate-500">カタカナ・全角英数は自動で正規化されます</span>
              </div>

              <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/70">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-900 text-slate-400">
                    <tr>
                      <th className="px-3 py-2">表示</th>
                      <th className="px-3 py-2">読み（正規化後）</th>
                      <th className="px-3 py-2">解説 / 状態</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {parsed.items.map((item) => (
                      <tr
                        key={item.lineNumber}
                        className={item.error ? "bg-rose-950/30 text-rose-200" : "text-slate-200"}
                      >
                        <td className="px-3 py-1.5 font-medium">{item.display || "—"}</td>
                        <td className="px-3 py-1.5 font-mono">{item.reading || "—"}</td>
                        <td className="px-3 py-1.5">
                          {item.error ? (
                            <span className="inline-flex items-center gap-1 text-rose-400">
                              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                              {item.error}
                            </span>
                          ) : (
                            <span className="text-slate-400">{item.hint || "OK"}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-3 border-t border-slate-800 px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800 cursor-pointer"
          >
            キャンセル
          </button>
          <button
            type="button"
            disabled={parsed.validCount === 0}
            onClick={handleConfirm}
            className="rounded-lg bg-gradient-to-r from-indigo-500 to-cyan-500 px-5 py-2 text-sm font-bold text-slate-950 transition hover:brightness-110 disabled:opacity-40 cursor-pointer"
          >
            有効な {parsed.validCount} 問を取り込む
          </button>
        </div>
      </div>
    </div>
  );
}
