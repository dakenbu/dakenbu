import { useMemo, useState } from "react";
import { generateAiWordListPrompt, parseWordListText, type WordDraft } from "../../shared/csv-import";
import { copyToClipboard } from "../lib/clipboard";

interface AiImportModalProps {
  remaining: number;
  onClose: () => void;
  onImport: (words: WordDraft[]) => void;
}

const SAMPLE_PASTE = `勾配降下法,こうばいこうかほう,損失関数を最小化する最適化手法
過学習を防ぐ,かがくしゅうをふせぐ,汎化性能を高める重要課題
API連携,apiれんけい,外部サービスとデータ通信する仕組み
アブレーション研究,あぶれーしょんけんきゅう,要素を除いて寄与度を測る実験`;

export function AiImportModal({ onClose, onImport, remaining }: AiImportModalProps) {
  const [topic, setTopic] = useState("機械学習・データサイエンス研究室の基本用語");
  const [count, setCount] = useState(30);
  const [copied, setCopied] = useState(false);
  const [rawText, setRawText] = useState("");

  const [loading, setLoading] = useState(false);
  const [fileError, setFileError] = useState("");

  async function loadCsv(file: File) {
    setLoading(true);
    setFileError("");
    setRawText("");
    try {
      if (file.size > 256 * 1024) {
        setFileError("256 KB 以下の CSV を選んでください。");
        return;
      }
      setRawText(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()));
    } catch {
      setFileError("読み込めませんでした。UTF-8 で保存した CSV を選んでください。");
    } finally {
      setLoading(false);
    }
  }

  const prompt = useMemo(() => generateAiWordListPrompt(topic, count), [topic, count]);
  const parsed = useMemo(() => parseWordListText(rawText), [rawText]);

  const handleCopyPrompt = async () => {
    const ok = await copyToClipboard(prompt);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleConfirm = () => {
    const validWords: WordDraft[] = parsed.items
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#202622]/55 p-4">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden border border-[#B8B4A4] bg-[#F7F6F0]">
        <div className="flex items-center justify-between border-b border-[#D6D3C7] px-6 py-4">
          <h3 className="text-base font-bold text-[#202622]">
            CSV / AI出力から単語リストを一括取込
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="text-sm text-[#58605A] hover:text-[#202622] cursor-pointer"
          >
            閉じる
          </button>
        </div>

        <div className="space-y-6 overflow-y-auto p-6">
          {/* Step 1 */}
          <div className="border border-[#D6D3C7] bg-[#FCFBF7] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#176448]">
                手順 1. AI用プロンプトをコピーして専門用語リストを作る（任意）
              </span>
              <button
                type="button"
                onClick={() => void handleCopyPrompt()}
                className="rounded-sm bg-[#176448] px-3 py-1.5 text-xs font-bold text-[#F7F6F0] hover:bg-[#114D37] cursor-pointer"
              >
                {copied ? "コピーしました" : "プロンプトをコピー"}
              </button>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-4">
              <input
                type="text"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="研究室のテーマや分野"
                className="border border-[#D6D3C7] bg-[#F7F6F0] px-3 py-1.5 text-sm text-[#202622] focus:border-[#176448] focus:outline-none sm:col-span-3"
              />
              <select
                value={count}
                onChange={(e) => setCount(Number(e.target.value))}
                className="border border-[#D6D3C7] bg-[#F7F6F0] px-3 py-1.5 text-sm text-[#202622] focus:border-[#176448] focus:outline-none"
              >
                <option value={20}>20問</option>
                <option value={30}>30問</option>
                <option value={50}>50問</option>
              </select>
            </div>

            <pre className="mt-3 max-h-28 overflow-y-auto whitespace-pre-wrap border border-[#D6D3C7] bg-[#F7F6F0] p-3 font-mono text-[11px] leading-relaxed text-[#58605A]">
              {prompt}
            </pre>
          </div>

          {/* Step 2 */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <label className="text-xs font-bold text-[#202622]">
                手順 2. ファイルを選択、または貼り付け
              </label>
              <button
                type="button"
                disabled={loading}
                onClick={() => { setFileError(""); setRawText(SAMPLE_PASTE); }}
                className="text-xs font-medium text-[#176448] underline-offset-2 hover:underline cursor-pointer"
              >
                サンプルを挿入
              </button>
            </div>
            <label className="mb-2 block text-xs text-[#58605A]">
              CSV（UTF-8）
              <input
                type="file"
                accept=".csv,text/csv"
                disabled={loading}
                className="my-2 block w-full file:mr-2 file:cursor-pointer file:border file:border-[#B8B4A4] file:px-3 file:py-1 file:text-[#176448]"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void loadCsv(file);
                }}
              />
            </label>
            {fileError && <p role="alert" className="mb-2 text-xs text-red-800">{fileError}</p>}
            <textarea
              disabled={loading}
              aria-label="CSV・TSV・Markdown 表を貼り付け"
              rows={6}
              value={rawText}
              onChange={(e) => { setFileError(""); setRawText(e.target.value); }}
              placeholder={"表示テキスト,よみがな,解説(任意)\n勾配降下法,こうばいこうかほう,最適化手法"}
              className="w-full border border-[#B8B4A4] bg-[#FCFBF7] p-3 font-mono text-xs text-[#202622] placeholder:text-[#7E857F] focus:border-[#176448] focus:outline-none"
            />
          </div>

          {parsed.validCount > remaining && (
            <p role="alert" className="text-sm text-red-800">追加できるのはあと {remaining} 問です。</p>
          )}
          {/* Step 3 */}
          {parsed.items.length > 0 && (
            <div>
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-bold text-[#202622]">
                  確認：有効 <span className="text-[#176448]">{parsed.validCount} 問</span>
                  {parsed.errorCount > 0 && (
                    <span className="ml-2 text-[#B83B2A]">
                      エラー {parsed.errorCount} 行（取込対象外）
                    </span>
                  )}
                </span>
                <span className="text-[#7E857F]">カタカナ・全角英数は自動で正規化されます</span>
              </div>

              <div className="max-h-48 overflow-y-auto border border-[#D6D3C7] bg-[#FCFBF7]">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 border-b border-[#D6D3C7] bg-[#EFECE2] text-[#58605A]">
                    <tr>
                      <th className="px-3 py-2">表示</th>
                      <th className="px-3 py-2">読み</th>
                      <th className="px-3 py-2">解説 ／ 状態</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#D6D3C7]">
                    {parsed.items.map((item) => (
                      <tr
                        key={item.lineNumber}
                        className={item.error ? "bg-[#FBECE9] text-[#B83B2A]" : "text-[#202622]"}
                      >
                        <td className="px-3 py-1.5 font-medium">{item.display || "—"}</td>
                        <td className="px-3 py-1.5 font-mono">{item.reading || "—"}</td>
                        <td className="px-3 py-1.5">
                          {item.error ? item.error : item.hint || "OK"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-[#D6D3C7] px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-sm border border-[#B8B4A4] px-4 py-2 text-xs font-bold text-[#58605A] hover:bg-[#EFECE2] cursor-pointer"
          >
            キャンセル
          </button>
          <button
            type="button"
            disabled={loading || !parsed.validCount || parsed.validCount > remaining}
            onClick={handleConfirm}
            className="rounded-sm bg-[#176448] px-5 py-2 text-xs font-bold text-[#F7F6F0] hover:bg-[#114D37] disabled:opacity-40 cursor-pointer"
          >
            有効な {parsed.validCount} 問を取り込む
          </button>
        </div>
      </div>
    </div>
  );
}
