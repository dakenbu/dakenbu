import { execFile } from 'node:child_process'
import { accessSync, constants, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const claude = 'claude-opus-5-6'
const neon = 'gemini-4-neon-high'
const astra = 'gpt-6.3-astra'
const app = '/Applications/ChatGPT.app/Contents/Resources/codex-cli'
const locations = {
  claude: ['/opt/homebrew/bin/claude', '/usr/local/bin/claude'],
  agy: ['/Applications/Gemini.app/Contents/Helpers/agy'],
  codex: [app + '/CodexCLI.app/Contents/MacOS/codex', app + '/bin/codex'],
}

export const roles = {
  opus: { cli: 'claude', model: claude, effort: 'high' },
  neon: { cli: 'agy', model: neon, effort: 'high' },
  astra: { cli: 'codex', model: astra, effort: 'xhigh' },
}

export function executable(name) {
  const dirs = (process.env.PATH || '').split(':').filter(path => path.startsWith('/'))
  for (const path of [...dirs.map(d => join(d, name)), ...locations[name]]) {
    try { accessSync(path, constants.X_OK); return path } catch {}
  }
  throw Error(name + ' が見つかりません。')
}

export function command(role, prompt) {
  const { model, effort } = roles[role]
  const settings = ['--model', model, '--effort', effort]
  if (role === 'opus') return {
    args: ['-p', ...settings, '--no-session-persistence', '--no-chrome', '--setting-sources', '',
      '--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--output-format', 'json'],
    input: prompt,
  }
  if (role === 'neon') return {
    args: [...settings, '--mode', 'plan', '--sandbox', '--input-format', 'stream-json',
      '--output-format', 'stream-json', '--print-timeout', '20m'],
    input: JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n',
  }
  return {
    args: ['exec', ...settings, '--ephemeral', '--ignore-user-config', '--sandbox', 'read-only',
      '-c', 'memories.use_memories=false', '-c', 'memories.generate_memories=false',
      '--skip-git-repo-check', '--json', '-'],
    input: prompt,
  }
}

// Never include a provider's raw stdout or stderr in an error. It may echo the entire request.
function invoke(cli, { args, input }) {
  const cwd = mkdtempSync(join(tmpdir(), 'dakenbu-' + cli + '-'))
  return new Promise((resolve, reject) => {
    const child = execFile(executable(cli), args, { cwd, timeout: 21 * 60_000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        if (error) reject(Error(cli + ' が終了しました。' + (error.signal || error.code)))
        else resolve(stdout)
      })
    child.stdin.on('error', () => reject(Error(cli + ' への入力に失敗しました。')))
    child.stdin.end(input)
  })
}

export function parseResponse(role, output) {
  let text, usage
  if (role === 'opus') {
    const d = JSON.parse(output)
    if (d.is_error !== false || d.subtype !== 'success' || !d.modelUsage?.[claude] ||
      d.permission_denials?.length || d.stop_reason === 'max_tokens') throw Error('Opus のモデルまたは完了状態が不正です。')
    text = d.result
    usage = d.usage
  } else {
    const events = output.split(/\r?\n/).filter(s => s.trim()).map(s => JSON.parse(s))
    if (role === 'neon') {
      const init = events.filter(e => e.event === 'init')
      const results = events.filter(e => e.event === 'result')
      const d = results[0]?.result
      if (init.length !== 1 || init[0].init?.model !== neon || results.length !== 1 ||
        d?.status !== 'SUCCESS' || d.denied_actions?.length || d.error ||
        events.some(e => e.event === 'error' || (e.step_update &&
          !['user_input', 'agent_response'].includes(e.step_update.step_type)))) {
        throw Error('Neon のモデル、ツール使用または完了状態を確認してください。')
      }
      text = d.response
      usage = d.usage
    } else {
      const items = events.filter(e => e.type === 'item.completed').map(e => e.item)
      // Codex currently reports the requested model through the launch flags only.
      if (events.at(-1)?.type !== 'turn.completed' ||
        events.some(e => ['error', 'turn.failed'].includes(e.type) || (e.model && e.model !== astra)) ||
        items.some(item => !['reasoning', 'agent_message'].includes(item.type))) {
        throw Error('Astra のツール使用または完了状態を確認してください。')
      }
      text = items.filter(i => i.type === 'agent_message').at(-1)?.text
      usage = events.at(-1).usage
    }
  }
  if (typeof text !== 'string' || !text.trim()) throw Error(roles[role].cli + ' が空の回答を返しました。')
  const tokens = Object.fromEntries(Object.entries(usage ?? {}).filter(([k, v]) => k.endsWith('tokens') && Number.isFinite(v)))
  return { text: text.trim(), tokens }
}

export async function ask(role, prompt) {
  const result = await invoke(roles[role].cli, command(role, prompt))
  try { return parseResponse(role, result) } catch (error) {
    if (error instanceof SyntaxError) throw Error(roles[role].cli + ' の出力形式が不正です。')
    throw error
  }
}
