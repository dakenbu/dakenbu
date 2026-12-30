import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { command, parseResponse, roles } from './agent-flow/models.mjs'
import { audit, coordinate, verdict } from './agent-flow/review.mjs'
import { bindScope, check, pack, start } from './agent-flow/snapshot.mjs'

const entry = join(import.meta.dirname, 'agent-flow.mjs')
let root
const dirs = []
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const write = (file, text) => writeFileSync(join(root, file), text)
const scope = {
  guarantees: {
    G1: { when: '一度の再接続', expect: '確定した勝敗が見える' },
    G2: { when: '複数の障害が重なっても', expect: '受理済み得点を二重計上しない' },
  },
  excluded: ['スリープと再切断が重なったときの全字幕の再生'],
}
const duplicate = {
  guarantee: 'G2', basis: 'trace', condition: '再接続後に同じ得点を再送',
  evidence: 'code.ts の submit が受理済みIDを確認せず加算する', impact: '得点が倍になる',
}
function begin(names, opts) {
  const dir = start(root, names, opts)
  dirs.push(dir)
  if (opts?.extend) return dir
  const bound = bindScope(root, dir, scope)
  dirs.push(bound)
  return bound
}
function sample() {
  const base = begin(['code.ts'])
  write('code.ts', 'new code\n')
  return pack(root, base, 'scope')
}
const answer = (id, extra = {}) => ({ text: JSON.stringify({
  revision: id, verdict: 'GO', summary: 'checked', findings: [], unverified: [], ...extra,
}) })

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-flow-test-')))
  dirs.push(root)
  git('init', '-q')
})
afterEach(() => {
  for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true })
})

it('requires explicit conditions, expected results and exclusions before packing', () => {
  const base = start(root, ['code.ts'])
  dirs.push(base)
  write('code.ts', 'edit')
  expect(() => pack(root, base, 'question')).toThrow(/保証/)
  for (const bad of [null, {}, { guarantees: scope.guarantees }, { ...scope, excluded: [' '] },
    { ...scope, guarantees: {} }, { ...scope, guarantees: { outside: scope.guarantees.G1 } },
    { ...scope, guarantees: { G1: { when: 'ordinary', expect: ' ' } } }]) {
    expect(() => bindScope(root, base, bad)).toThrow()
  }
  const bound = execFileSync(process.execPath, [entry, 'scope', base], {
    cwd: root, input: JSON.stringify(scope), encoding: 'utf8',
  }).trim()
  dirs.push(bound)
  const p = pack(root, bound, 'question')
  expect(JSON.parse(execFileSync(process.execPath, [entry, 'check', p.path], { cwd: root })).scope).toEqual(scope)
  expect(() => pack(root, base, 'question')).toThrow()
})

it('pins the same guarantees through additions, split packets and repairs, with a new edition on scope changes', () => {
  write('A', 'initial\n')
  const base = begin(['A'])
  write('A', 'first\n')
  const expanded = begin(['B'], { extend: base })
  write('B', 'extra\n')
  for (const file of ['A', 'B']) {
    const p = pack(root, expanded, 'part ' + file, { only: [file] })
    expect(check(root, p.path).scope).toEqual(scope)
    expect(check(root, p.path).body).toContain(JSON.stringify(scope))
  }
  write('A', 'fixed\n')
  const final = pack(root, expanded, 'recheck')
  const revised = bindScope(root, expanded, { ...scope, excluded: [] })
  dirs.push(revised)
  const next = pack(root, revised, 'recheck')
  expect(next.edition).not.toBe(final.edition)
  expect(check(root, next.path).scope.excluded).toEqual([])
  expect(check(root, next.path).body).toContain('-initial\n+fixed')
  expect(check(root, final.path).scope).toEqual(scope)
  const file = join(expanded, 'base.json')
  const data = JSON.parse(readFileSync(file))
  data.scope.guarantees.G1.when = 'edited'
  writeFileSync(file, JSON.stringify(data))
  expect(() => check(root, final.path)).toThrow()
})

it('isolates in-progress files from unrelated edits, including staged and untracked files', () => {
  write('code.ts', 'staged\n')
  git('add', 'code.ts')
  write('code.ts', 'work in progress\n')
  write('unrelated', 'other task')
  write('removed', 'obsolete\n')
  const base = begin(['code.ts', 'new file', 'removed'])
  write('code.ts', 'first fix\n')
  write('new file', 'tests\n')
  rmSync(join(root, 'removed'))
  const one = pack(root, base, 'scope')
  write('unrelated', 'other changes')
  const { body } = check(root, one.path)
  expect(body).toContain('-work in progress')
  expect(body).toContain('+tests')
  expect(body).toContain('-obsolete')
  expect(body).not.toMatch(/other task|other changes|staged/)
  expect(git('show', ':code.ts')).toBe('staged')
  write('code.ts', 'second fix\n')
  expect(() => check(root, one.path)).toThrow()
  const two = pack(root, base, 'scope')
  expect(two.id).not.toBe(one.id)
  expect(check(root, two.path).body).toContain('-work in progress')
  expect(check(root, two.path).body).not.toContain('first fix')
})

it('reads immutable base, final and context from Git even if the checkout has drifted', () => {
  function revision() {
    git('add', 'test', 'spec')
    return git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit-tree', git('write-tree'), '-m', 'test')
  }
  write('test', 'v1\n')
  write('spec', 'first')
  const base = begin(['test'], { base: revision() })
  write('test', 'v2\n')
  write('spec', 'second')
  const head = revision()
  write('spec', 'unrelated')
  write('test', 'dirty')
  const p = pack(root, base, 'audit', { head, context: ['spec'] })
  expect(p.omitted).toBe(1)
  const { body } = check(root, p.path)
  expect(body).toContain('-v1\n+v2')
  expect(body).toContain('second')
  expect(body).not.toMatch(/dirty|unrelated/)
})

it('keeps a case-only rename distinct even on case-insensitive macOS volumes', () => {
  write('Foo.ts', 'same\n')
  git('add', 'Foo.ts')
  const ref = git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit-tree', git('write-tree'), '-m', 'test')
  const names = ['Foo.ts', 'foo.ts']
  const original = begin(names)
  renameSync(join(root, 'Foo.ts'), join(root, 'foo.ts'))
  for (const base of [original, begin(names, { base: ref })]) {
    const p = pack(root, base, 'rename')
    const { body } = check(root, p.path)
    expect(body).toContain('before/Foo.ts')
    expect(body).toContain('after/foo.ts')
    expect(body).not.toContain('after/Foo.ts')
    expect(body).not.toContain('before/foo.ts')
  }
})

it('detects an unstaged case-only move and edit even if normal Git discovery hides the destination', () => {
  git('config', 'core.ignoreCase', 'true')
  write('Foo.ts', 'old\n')
  git('add', 'Foo.ts')
  const base = git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit-tree', git('write-tree'), '-m', 'case')
  const before = begin(['Foo.ts'])
  renameSync(join(root, 'Foo.ts'), join(root, 'foo.ts'))
  write('foo.ts', 'edited\n')
  const diff = git('diff', '--no-renames', '--name-only', base)
  const untracked = git('-c', 'core.ignoreCase=false', 'ls-files', '--others', '--exclude-standard')
  expect([diff, untracked]).toEqual(['Foo.ts', 'foo.ts'])
  if (existsSync(join(root, 'Foo.ts'))) {
    expect(() => pack(root, before, 'scope')).toThrow(/改名/)
    expect(() => pack(root, begin([diff], { base }), 'scope')).toThrow(/改名/)
    expect(() => pack(root, begin([untracked], { base }), 'scope')).toThrow(/改名/)
  }
  const p = pack(root, begin([diff, untracked], { base }), 'scope')
  expect(p.omitted).toBe(0)
  expect(check(root, p.path).body).toContain('+edited')
})

it('tracks a file replaced by a directory and the reverse, in Git and in the worktree', () => {
  function commit() {
    git('add', '--all', '--', 'guide')
    return git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit-tree', git('write-tree'), '-m', 'tree')
  }
  write('guide', 'old file\n')
  const names = ['guide', 'guide/index.md']
  const flat = commit()
  const original = begin(names)
  rmSync(join(root, 'guide'))
  mkdirSync(join(root, 'guide'))
  write('guide/index.md', 'new page\n')
  const nested = commit()
  const read = (base, head) => check(root, pack(root, base, 'move', { head }).path).body
  for (const body of [read(original), read(begin(names, { base: flat }), nested)]) {
    expect(body).toContain('-old file')
    expect(body).toContain('+new page')
  }
  const reverse = begin(names)
  rmSync(join(root, 'guide'), { recursive: true })
  write('guide', 'old file\n')
  for (const body of [read(reverse), read(begin(names, { base: nested }), flat)]) {
    expect(body).toContain('+old file')
    expect(body).toContain('-new page')
  }
})

it('repackages the original change after withdrawing a planned addition and notices if it returns', () => {
  write('A', 'before\n')
  const base = begin(['A', 'B'])
  write('A', 'after\n')
  write('B', 'draft\n')
  const first = pack(root, base, 'scope')
  rmSync(join(root, 'B'))
  expect(() => check(root, first.path)).toThrow()
  const second = pack(root, base, 'scope')
  expect(check(root, second.path).body).toContain('-before\n+after')
  expect(check(root, second.path).body).not.toContain('draft')
  write('B', 'returned')
  expect(() => check(root, second.path)).toThrow()
})

it('adds an existing dirty file before editing it without rebasing any earlier changes', () => {
  write('A', 'prior A\n')
  write('B', 'prior B\n')
  const base = begin(['A'])
  write('A', 'first change\n')
  const first = pack(root, base, 'scope')
  const expanded = begin(['B'], { extend: base })
  expect(() => begin(['A'], { extend: base })).toThrow()
  write('B', 'fix\n')
  const next = pack(root, expanded, 'scope')
  const { body } = check(root, next.path)
  expect(body).toContain('-prior A\n+first change')
  expect(body).toContain('-prior B\n+fix')
  expect(check(root, first.path).body).not.toContain('prior B')
  expect(first.edition).not.toBe(next.edition)
})

it('splits large changes without sharing unselected material or mixing editions', () => {
  write('A', 'uncommitted A\n')
  write('B', 'uncommitted B\n')
  const base = begin(['A', 'B'])
  write('A', 'x'.repeat(270 * 1024))
  write('B', 'y'.repeat(270 * 1024))
  expect(() => pack(root, base, 'scope')).toThrow(/大きすぎ/)
  expect(() => pack(root, base, 'scope', { only: ['unknown'] })).toThrow()
  const a = pack(root, base, 'scope', { only: ['A'] })
  const b = pack(root, base, 'scope', { only: ['B'] })
  expect(a.id).not.toBe(b.id)
  expect(a.edition).toBe(b.edition)
  expect(check(root, a.path).body).toContain('-uncommitted A')
  expect(check(root, a.path).body).not.toContain('uncommitted B')
  expect(check(root, b.path).body).toContain('-uncommitted B')
  write('B', 'changed')
  expect(() => check(root, a.path)).toThrow()
  expect(pack(root, base, 'scope', { only: ['A'] }).edition).not.toBe(a.edition)
})

it('checks full documents, file modes, context, packet integrity and repo identity', () => {
  write('spec', 'abc')
  write('source', 'def')
  const p = pack(root, begin(['spec'], { full: true }), 'scope', { context: ['source'] })
  expect(check(root, p.path).body).toContain('+abc')
  expect(() => check(root + '-other', p.path)).toThrow()
  write('source', 'new')
  expect(() => check(root, p.path)).toThrow()
  write('source', 'def')
  chmodSync(join(root, 'spec'), 0o755)
  expect(() => check(root, p.path)).toThrow()
  chmodSync(join(root, 'spec'), 0o644)
  writeFileSync(join(p.path, 'packet.txt'), 'different')
  expect(() => check(root, p.path)).toThrow()
})

it('does not read ignored files, secrets, symlinks, binary files or out-of-tree paths', () => {
  write('.gitignore', 'private/\n')
  mkdirSync(join(root, 'private'))
  write('private/data', 'ignored')
  write('binary', 'abc\0def')
  symlinkSync(root, join(root, 'link'))
  for (const path of ['.dev.vars', 'a/.env.local', 'a/file.pem', '../out', '/outside', '.git/config',
    'link/not-yet-created', 'private/data', 'binary', 'a/../../b']) {
    expect(() => start(root, [path])).toThrow()
  }
  const dir = begin(['new'])
  write('new', 'added')
  expect(() => pack(root, dir, 'review', { context: ['private/data'] })).toThrow()
})

it('requires a real change and a review question, detects CLI errors without contacting a model', () => {
  write('new', 'draft')
  const dir = begin(['new'])
  expect(() => pack(root, dir, 'scope')).toThrow()
  expect(() => pack(root, dir, ' ')).toThrow()
  expect(() => pack(root, begin(['missing']), 'scope')).toThrow()
  expect(() => start(root, [], {})).toThrow()
  const result = spawnSync(process.execPath, [entry, 'audit', '--base', 'HEAD'], { cwd: root })
  expect(result.status).toBe(1)
})

it('plans behavior changes with a diagram before scope and preserves the coordinator response', async () => {
  const task = '保存に失敗したら同じ画面で再試行する。'
  const result = { text: 'flowchart TD\n  A[送信] --> B{保存できたか}' }
  const plan = vi.fn().mockResolvedValue(result)
  expect(await coordinate(task, plan)).toEqual(result)
  expect(plan).toHaveBeenCalledTimes(1)
  const [role, prompt] = plan.mock.calls[0]
  expect(role).toBe('opus')
  const [rules, request] = prompt.split('\n依頼と資料\n')
  expect(request).toBe(task)
  expect(rules).toContain('Mermaid')
  expect(rules.indexOf('Mermaid')).toBeLessThan(rules.indexOf('"guarantees"'))
  for (const cue of ['未決', '色', '再試行', '復帰', '文言', '省略', '監査後']) expect(rules).toContain(cue)
})

it('shares the same specification diagram and cases across reviewers and invalidates outdated references', async () => {
  const base = begin(['code.ts', 'test.ts'])
  write('code.ts', 'changed')
  write('test.ts', 'reconnect')
  const diagram = 'flowchart TD\n  A[再接続] --> B[確定した勝敗を表示]'
  const cases = 'G1 一度の再接続で勝敗を確認。G2 再送でも得点は一度だけ。'
  write('spec.md', diagram)
  const packets = ['code.ts', 'test.ts'].map(name =>
    pack(root, base, cases, { context: ['spec.md'], only: [name] }))
  for (const packet of packets) {
    const call = vi.fn(async () => answer(packet.id))
    expect((await audit(root, packet.path, call)).status).toBe('GO')
    expect(call).toHaveBeenCalledTimes(3)
    const prompts = new Set(call.mock.calls.map(([, text]) => text))
    expect(prompts.size).toBe(1)
    const [prompt] = prompts
    expect(prompt).toContain(diagram)
    expect(prompt).toContain(cases)
    expect(prompt.split('監査資料\n')[0]).toMatch(/フローチャート.*実装.*(試験|テスト)/)
  }
  const revised = diagram + '\n  A --> C[受理済みの得点を保持]'
  write('spec.md', revised)
  for (const packet of packets) expect(() => check(root, packet.path)).toThrow()
  const updated = pack(root, base, cases, { context: ['spec.md'], only: ['code.ts'] })
  expect(updated.id).not.toEqual(packets[0].id)
  expect(check(root, updated.path).body).toContain(revised)
  const inline = pack(root, base, cases + '\n' + revised)
  expect(check(root, inline.path).body).toContain(revised)
  expect(check(root, inline.path).scope).toEqual(scope)
})

it('offers only the current task to the coordinator and sends identical input to three independent reviewers', async () => {
  const plan = vi.fn().mockResolvedValue({ text: 'plan' })
  await coordinate('scope', plan)
  expect(plan).toHaveBeenCalledWith('opus', expect.stringContaining('scope'))
  const p = sample()
  const call = vi.fn(async role => answer(p.id, { summary: 'private-answer-' + role }))
  const report = await audit(root, p.path, call)
  expect(report.status).toBe('GO')
  expect(call.mock.calls.map(([role]) => role).sort()).toEqual(['astra', 'neon', 'opus'])
  expect(new Set(call.mock.calls.map(([, prompt]) => prompt)).size).toBe(1)
  expect(call.mock.calls[0][1]).toContain(JSON.stringify(scope))
  expect(call.mock.calls[0][1]).not.toContain('private-answer')
  expect(JSON.parse(readFileSync(report.record)).revision).toBe(p.id)
})

it('never counts an empty, mismatched, rejected or unavailable response as approval', async () => {
  const p = sample()
  for (const bad of ['', 'OK', answer('old').text, answer(p.id, { verdict: 'pass' }).text]) {
    expect(() => verdict(p.id, bad, scope)).toThrow()
  }
  for (const bad of [{ findings: ['bug'] }, { verdict: 'NO-GO' }, { summary: '' }, { unverified: null }]) {
    const report = await audit(root, p.path, async () => answer(p.id, bad))
    expect(report.status).toBe('INCOMPLETE')
  }
  const failed = await audit(root, p.path, async role => {
    if (role === 'neon') throw Error('offline')
    return answer(p.id)
  })
  expect(failed.status).toBe('INCOMPLETE')
  expect(failed.results.filter(r => r.verdict === 'GO')).toHaveLength(2)
  const no = await audit(root, p.path, async role =>
    answer(p.id, role === 'opus' ? { verdict: 'NO-GO', findings: [duplicate] } : {}))
  expect(no.status).toBe('NO-GO')
  expect(no.record).not.toBe(failed.record)
})

it('retains the original vote, valid evidence and notes alongside malformed findings', () => {
  const outside = { ...duplicate, guarantee: 'outside', impact: '要報告の被害' }
  for (const bad of [{ guarantee: 'G99' }, { guarantee: 'G1,G2' }, { impact: '' }]) {
    const invalid = { ...duplicate, ...bad }
    for (const findings of [[invalid, duplicate, outside], [outside, duplicate, invalid]]) {
      const result = verdict('id', answer('id', { verdict: 'NO-GO', findings }).text, scope)
      expect(result).toMatchObject({
        verdict: 'NO-GO', findings: [duplicate], observations: [outside],
        invalidFindings: [invalid], error: expect.any(String),
      })
    }
  }
})

it('marks a partial report incomplete but keeps the only evidence of a breach in the local record', async () => {
  const p = sample()
  const bad = { ...duplicate, guarantee: 'G99' }
  const report = await audit(root, p.path, async role =>
    answer(p.id, role === 'astra' ? { verdict: 'NO-GO', findings: [duplicate, bad] } : {}))
  expect(report.status).toBe('INCOMPLETE')
  const saved = JSON.parse(readFileSync(report.record))
  expect(saved.results.find(r => r.role === 'astra')).toMatchObject({
    verdict: 'NO-GO', findings: [duplicate], invalidFindings: [bad], error: expect.any(String),
  })
})

it('retains a non-array findings value for inspection without treating it as a repair candidate', async () => {
  const p = sample()
  for (const value of [duplicate, duplicate.evidence, null]) {
    const report = await audit(root, p.path, async role =>
      answer(p.id, role === 'astra' ? { verdict: 'NO-GO', findings: value } : {}))
    expect(report.status).toBe('INCOMPLETE')
    const saved = JSON.parse(readFileSync(report.record))
    expect(saved.results.find(r => r.role === 'astra')).toMatchObject({
      verdict: 'NO-GO', findings: [], observations: [], invalidFindings: [value], error: expect.any(String),
    })
  }
})

it('keeps a rare presentation issue separate from a confirmed violation under the same failures', async () => {
  const p = sample()
  const note = {
    guarantee: 'outside', basis: 'trace', severity: 'High', condition: 'スリープと再切断と速報欠落',
    evidence: 'code.ts で復帰時は最新の状態だけを取得', impact: '古い字幕が抜ける',
  }
  const guess = { ...duplicate, basis: 'hypothesis', severity: 'High', evidence: '同一のIDが届くか不明' }
  const run = (verdict, ...findings) => audit(root, p.path, async role =>
    answer(p.id, role === 'astra' ? { verdict, findings } : {}))
  const advisory = await run('NO-GO', note, guess)
  expect(advisory.status).toBe('REVIEW')
  expect(advisory.results.find(r => r.role === 'astra')).toMatchObject({
    verdict: 'NO-GO', findings: [], observations: [note, guess],
  })
  expect((await run('GO', note, guess)).status).toBe('GO')
  expect((await run('GO', { ...note, guarantee: 'unknown' })).status).toBe('REVIEW')
  const breach = { ...duplicate, condition: note.condition, basis: 'test', evidence: '再送試験の実測値 20、期待値 10' }
  const mixed = await run('NO-GO', note, breach)
  expect(mixed.status).toBe('NO-GO')
  expect(mixed.results.find(r => r.role === 'astra')).toMatchObject({ findings: [breach], observations: [note] })
  for (const invalid of [{ guarantee: 'G9' }, { condition: '' }, { evidence: ' ' }, { basis: 'High' }, { impact: '' }]) {
    expect((await run('NO-GO', { ...duplicate, ...invalid })).status).toBe('INCOMPLETE')
  }
  const inconsistent = await run('GO', duplicate)
  expect(inconsistent.status).toBe('INCOMPLETE')
  expect(inconsistent.results.find(r => r.role === 'astra')).toMatchObject({
    verdict: 'GO', findings: [duplicate], error: expect.any(String),
  })
})

it('blocks changed material before dispatch and invalidates even unanimous approval after a concurrent edit', async () => {
  const p = sample()
  const call = vi.fn(async () => {
    write('code.ts', 'updated')
    return answer(p.id)
  })
  expect((await audit(root, p.path, call)).status).toBe('STALE')
  await expect(audit(root, p.path, call)).rejects.toThrow()
  expect(call).toHaveBeenCalledTimes(3)
})

it('uses explicit model and effort, independent sessions and stdin rather than shell arguments', () => {
  for (const [role, { model, effort }] of Object.entries(roles)) {
    const { args, input } = command(role, 'private-material')
    expect(args[args.indexOf('--model') + 1]).toBe(model)
    expect(args[args.indexOf('--effort') + 1]).toBe(effort)
    expect(args.join(' ')).not.toMatch(/private-material|resume|continue|dangerously/)
    expect(input).toContain('private-material')
  }
  expect(command('astra', 'x').args).toContain('read-only')
  expect(command('neon', 'x').args).toContain('plan')
  expect(command('opus', 'x').args).toContain('--no-session-persistence')
})

it('checks provider-specific completion, denied actions, routing and nonempty final messages', () => {
  const stream = (...events) => events.map(e => JSON.stringify(e)).join('\n')
  const opus = { subtype: 'success', is_error: false, result: 'ok', modelUsage: { 'claude-opus-5-6': {} } }
  expect(parseResponse('opus', stream(opus)).text).toBe('ok')
  for (const bad of [{ is_error: true }, { modelUsage: {} }, { permission_denials: ['no'] }]) {
    expect(() => parseResponse('opus', stream({ ...opus, ...bad }))).toThrow()
  }
  const init = { event: 'init', init: { model: 'gemini-4-neon-high' } }
  const neon = result => parseResponse('neon', stream(init, { event: 'result', result }))
  expect(neon({ status: 'SUCCESS', response: 'ok' }).text).toBe('ok')
  expect(() => neon({ status: 'SUCCESS', response: '' })).toThrow()
  expect(() => neon({ status: 'SUCCESS', response: 'ok', denied_actions: ['b'] })).toThrow()
  expect(() => parseResponse('neon', stream(init, { step_update: { step_type: 'read_file' } },
    { event: 'result', result: { status: 'SUCCESS', response: 'ok' } }))).toThrow()
  const item = { type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }
  expect(parseResponse('astra', stream(item, { type: 'turn.completed' })).text).toBe('ok')
  expect(() => parseResponse('astra', stream(item, { type: 'turn.failed' }))).toThrow()
  expect(() => parseResponse('astra', stream(item, { type: 'turn.completed', model: 'other' }))).toThrow()
  expect(() => parseResponse('astra', stream({ type: 'turn.completed' }))).toThrow()
})

it('exposes actual CLI exit codes, keeps raw messages private and distinguishes review from implementation', () => {
  const p = sample()
  const bin = join(root, 'clients')
  mkdirSync(bin)
  const mock = `#!/usr/bin/env node
const fs = require('node:fs')
const cli = require('node:path').basename(process.argv[1])
const args = process.argv.slice(2)
const body = fs.readFileSync(0, 'utf8')
const output = args.indexOf('--output-last-message')
if (output >= 0) {
  if (cli !== 'codex' || process.cwd() !== fs.realpathSync(process.env.EXPECT_ROOT) ||
    !args.includes('workspace-write') || !args.includes('--ephemeral') || !body.includes('assignment')) process.exit(5)
  fs.writeFileSync(args[output+1], 'implemented')
  process.exit(0)
}
const fail = process.env.REVIEW_TEST
if (fail === 'missing' && cli === 'agy') {
  console.error('private stderr message')
  process.exit(7)
}
const send = data => console.log(JSON.stringify(data))
const issue = (fail === 'reject' && cli === 'claude') || (fail === 'advice' && cli === 'codex')
const finding = ${JSON.stringify(duplicate)}
if (fail === 'advice') finding.guarantee = 'outside'
const response = JSON.stringify({revision: process.env.REVISION_ID, verdict: issue ? 'NO-GO' : 'GO',
  findings: issue ? [finding] : [], summary: 'private summary', unverified: []})
if (cli === 'claude') send({is_error:false,subtype:'success',result:response,modelUsage:{'claude-opus-5-6':{}}})
if (cli === 'agy') {
  send({event:'init',init:{model:'gemini-4-neon-high'}})
  send({event:'result',result:{status:'SUCCESS',response}})
}
if (cli === 'codex') {
  send({type:'item.completed',item:{type:'agent_message',text:response}})
  send({type:'turn.completed'})
}
`
  for (const name of ['claude', 'agy', 'codex']) writeFileSync(join(bin, name), mock, { mode: 0o700 })
  const run = (args, scenario) => spawnSync(process.execPath, [entry, ...args], {
    cwd: root, encoding: 'utf8', input: 'assignment', timeout: 8000,
    env: { ...process.env, PATH: bin + ':' + process.env.PATH, EXPECT_ROOT: root, REVISION_ID: p.id, REVIEW_TEST: scenario },
  })
  expect(run(['doctor']).stdout).toContain(join(bin, 'claude'))
  expect(run(['implement']).stdout.trim()).toBe('implemented')
  for (const [scenario, code, status] of [
    ['pass', 0, 'GO'], ['reject', 2, 'NO-GO'], ['missing', 3, 'INCOMPLETE'], ['advice', 3, 'REVIEW'],
  ]) {
    const res = run(['audit', p.path], scenario)
    expect(res.status, res.stderr).toBe(code)
    expect(JSON.parse(res.stdout).status).toBe(status)
    if (scenario === 'advice') {
      const astra = JSON.parse(res.stdout).results.find(r => r.role === 'astra')
      expect(astra).toMatchObject({ verdict: 'NO-GO', findings: [], observations: [{ guarantee: 'outside' }] })
    }
    expect(res.stdout + res.stderr).not.toMatch(/private (summary|stderr)/)
  }
}, 30000)
