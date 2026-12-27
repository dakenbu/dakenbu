#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { executable, roles } from './agent-flow/models.mjs'
import { audit, coordinate } from './agent-flow/review.mjs'
import { bindScope, check, pack, repo, start } from './agent-flow/snapshot.mjs'

const help = `node scripts/agent-flow.mjs <command>  (run from the repository root)
  doctor                              show the installed CLI paths, no model calls
  coordinate < task.txt               ask Claude Code to plan or triage
  start [--base REF | --full | --extend BASE] -- FILE...  save a baseline, default current files
  scope BASE < scope.json             freeze guarantees with the original files, print new BASE
  implement < assignment.txt           run one fresh Codex implementation in this checkout
  pack BASE [--head REF] [--context FILE]... [--only FILE]... < criteria.txt
                                      freeze selected changes locally, print review path
  check REVIEW                        compare the packet and selected sources locally
  audit REVIEW                        send packet.txt to all three independent reviewers
Exit codes: 0 success/GO, 1 command error, 2 NO-GO, 3 INCOMPLETE/STALE/REVIEW.`

function input() {
  if (process.stdin.isTTY) throw Error('依頼を標準入力で渡してください。')
  const text = readFileSync(0, 'utf8').trim()
  if (!text) throw Error('入力が空です。')
  return text
}

async function implement(root, assignment) {
  const result = join(mkdtempSync(join(tmpdir(), 'dakenbu-code-')), 'answer.txt')
  const instructions = `打鍵部の実装役です。AGENTS.md の規約に従い、下記の一つの変更と検証だけを行ってください。
調整役や監査役の起動、別セッションの起動、コミット、プッシュ、デプロイ、外部への投稿は禁止です。
並行作業を保ち、範囲外の変更が必要ならその理由を返してください。
最後に変更したファイル、実行した検証と結果、未確認事項を簡潔に返してください。

${assignment}`
  const child = spawn(executable('codex'), ['exec', '--model', roles.astra.model, '--ephemeral',
    '--sandbox', 'workspace-write', '--output-last-message', result, '-'],
    { cwd: root, stdio: ['pipe', 'ignore', 'ignore'] })
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
    child.stdin.once('error', reject)
    child.stdin.end(instructions)
  })
  if (code !== 0) throw Error('実装が完了しませんでした。変更の有無を確認してください。終了コード ' + code)
  const answer = readFileSync(result, 'utf8').trim()
  if (!answer) throw Error('実装結果が空です。作業場所を確認してください。')
  console.log(answer)
}

async function main([cmd, ...args]) {
  if (!cmd || cmd === '--help') return console.log(help)
  const repeated = { type: 'string', multiple: true }
  const options = cmd === 'start' ? { base: { type: 'string' }, full: { type: 'boolean' }, extend: { type: 'string' } }
    : cmd === 'pack' ? { head: { type: 'string' }, context: repeated, only: repeated } : {}
  const { values, positionals: paths } = parseArgs({ args, options, allowPositionals: true })
  const n = paths.length
  if (cmd === 'doctor' && !n) {
    for (const role of Object.values(roles)) console.log(role.model, role.effort, executable(role.cli))
    return
  }
  if (cmd === 'coordinate' && !n) return console.log((await coordinate(input())).text)
  const root = repo()
  if (cmd === 'start') return console.log(start(root, paths, values))
  if (cmd === 'scope' && n === 1) return console.log(bindScope(root, paths[0], JSON.parse(input())))
  if (cmd === 'implement' && !n) return implement(root, input())
  if (cmd === 'pack' && n === 1) {
    const packet = pack(root, paths[0], input(), values)
    if (packet.omitted) console.error('指定外の変更もあります。未追跡ファイルを含め、差分に含めなかった件数', packet.omitted)
    return console.log(packet.path)
  }
  if (cmd === 'check' && n === 1) {
    const { id, edition, only, scope } = check(root, paths[0])
    return console.log(JSON.stringify({ id, edition, only, scope }))
  }
  if (cmd === 'audit' && n === 1) {
    const report = await audit(root, paths[0], undefined, role => console.error(role, 'の監査処理が終了しました。'))
    // Keep the full evidence in the local record. Print only what the caller needs to decide next.
    const results = report.results.map(({ role, verdict, error, findings, observations, unverified }) =>
      ({ role, verdict, error, findings, observations, unverified }))
    console.log(JSON.stringify({ ...report, results }, null, 2))
    process.exitCode = report.status === 'GO' ? 0 : report.status === 'NO-GO' ? 2 : 3
    return
  }
  throw Error(help)
}

main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof SyntaxError ? '作業記録の形式が不正です。' : error.message)
  process.exitCode = 1
})
