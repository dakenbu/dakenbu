import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'

const digest = data => createHash('sha256').update(data).digest('hex')
const sizeLimit = 512 * 1024
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function git(root, args, allowed = [0]) {
  const result = spawnSync('git', args, { cwd: root, maxBuffer: 8 * sizeLimit })
  if (result.error || !allowed.includes(result.status)) throw Error('git ' + args[0] + ' に失敗しました。対象の版とパスを確認してください。')
  return result
}

export function repo() {
  return realpathSync(utf8.decode(git(process.cwd(), ['rev-parse', '--show-toplevel']).stdout).trimEnd())
}

function revision(root, ref) {
  if (ref == null) return 'worktree'
  return utf8.decode(git(root, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).stdout).trim()
}

// Only explicitly named, non-ignored text files. A missing file represents an addition or deletion.
function source(root, name, rev, selected = []) {
  const parts = name.split('/')
  if (/^(?:src\/worker\/private|data\/practice-drafts)\//i.test(name) ||
    /[\\\x00-\x1f\x7f:]/.test(name) || parts.some(p => !p || p === '.' || p === '..' ||
    /^(?:\.git|\.dev\.vars.*|\.env.*|\.wrangler|node_modules|\.npmrc|\.netrc|credentials(?:\..*)?|.*\.(?:pem|key|p12|pfx))$/i.test(p))) {
    throw Error('対象外のパスです。公開可能なリポジトリ内のファイルを個別に指定してください。')
  }
  let bytes, mode
  if (rev === 'worktree') {
    if (git(root, ['check-ignore', '-q', '--', name], [0, 1]).status === 0) throw Error('Git の除外対象です。')
    let path = root
    let entry
    for (const part of parts) {
      if (entry?.isFile()) return null
      path = join(path, part)
      entry = lstatSync(path, { throwIfNoEntry: false })
      if (!entry) return null
      if (entry.isSymbolicLink()) throw Error('シンボリックリンクは対象外です。')
    }
    // The old file and the new child are separate paths when a page becomes a directory.
    if (entry.isDirectory()) return null
    if (!entry.isFile() || entry.size > sizeLimit) throw Error('対象は小さなテキストファイルに限定してください。')
    // On macOS lstat("Foo.ts") can resolve a different spelling that Git omits from status.
    if (process.platform === 'darwin') {
      const actual = relative(realpathSync.native(root), realpathSync.native(path)).normalize()
      if (actual !== name.normalize()) {
        if (!selected.some(p => p.normalize() === actual)) throw Error('改名前と改名後の正確なパスを両方指定してください。')
        return null
      }
    }
    mode = entry.mode & 0o100 ? '100755' : '100644'
    bytes = readFileSync(path)
  } else {
    const object = utf8.decode(git(root, ['--literal-pathspecs', 'ls-tree', '-z', rev, '--', name]).stdout)
    if (!object || object.startsWith('040000 tree ')) return null
    const match = /^(100644|100755) blob ([a-f0-9]+)\t/.exec(object)
    if (!match) throw Error('通常ファイルを個別に指定してください。')
    mode = match[1]
    bytes = git(root, ['cat-file', 'blob', match[2]]).stdout
  }
  if (bytes.length > sizeLimit || bytes.includes(0)) throw Error('大きなファイルとバイナリは別途確認してください。')
  return { name, mode, text: utf8.decode(bytes) }
}

export function save(path, data) {
  writeFileSync(path, data, { flag: 'wx', mode: 0o600 })
}

export function start(root, paths, { base, full, extend } = {}) {
  if ([base, full, extend].filter(Boolean).length > 1) throw Error('--base、--full、--extend は一つだけ指定してください。')
  const prior = extend ? readBase(root, extend) : null
  const ref = prior?.ref ?? (full ? 'empty' : revision(root, base))
  // Never resample an already captured path when expanding an assignment.
  const entries = prior?.entries ?? []
  const all = [...entries.map(e => e.name), ...paths]
  if (!paths.length || new Set(all).size !== all.length) throw Error('追加するファイルだけを重複なく指定してください。')
  for (const name of paths) entries.push({ name, before: ref === 'empty' ? null : source(root, name, ref, all) })
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  return saveBase({ root, ref, entries, scope: prior?.scope })
}

function saveBase(base) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dakenbu-flow-')))
  save(join(dir, 'base.json'), JSON.stringify(base))
  return dir
}

function readBase(root, dir) {
  const path = realpathSync(dir)
  if (dirname(path) !== realpathSync(tmpdir()) || !/\/dakenbu-flow-[\w-]+$/.test(path) ||
    statSync(path).uid !== process.getuid() || statSync(path).mode & 0o077) throw Error('このユーザーの作業記録を指定してください。')
  const base = JSON.parse(readFileSync(join(path, 'base.json'), 'utf8'))
  if (base.root !== root) throw Error('基点と作業場所が異なります。')
  return base
}

function validateScope(scope) {
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  const exactFields = (value, ...keys) => record(value) && Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key))
  const text = value => typeof value === 'string' && value.trim().length > 0
  if (scope === undefined) throw Error('保証範囲（scope）が未設定です。保証範囲を設定した基点を指定してください。')
  if (!exactFields(scope, 'guarantees', 'excluded')) {
    throw Error('保証範囲（scope）には guarantees と excluded の2項目だけを指定してください。')
  }
  if (!record(scope.guarantees) || !Object.keys(scope.guarantees).length) {
    throw Error('保証範囲（scope）の guarantees には1件以上の保証を ID ごとに指定してください。')
  }
  if (!Array.isArray(scope.excluded) || !scope.excluded.every(text)) {
    throw Error('保証範囲（scope）の excluded には空でない文字列の配列を指定してください。空配列も使えます。')
  }
  for (const [id, item] of Object.entries(scope.guarantees)) {
    if (!/^G[1-9]\d*$/.test(id)) throw Error('保証範囲（scope）の ID は G1 など、G と先頭に 0 のない正の整数で指定してください。')
    if (!exactFields(item, 'when', 'expect') || !text(item.when) || !text(item.expect)) {
      throw Error('保証範囲（scope）の ' + id + ' には空でない文字列の when と expect だけを指定してください。')
    }
  }
}

export function bindScope(root, dir, scope) {
  const base = readBase(root, dir)
  validateScope(scope)
  return saveBase({ ...base, scope })
}

function material(root, dir, { request, head, context }) {
  const { ref, entries, scope } = readBase(root, dir)
  validateScope(scope)
  if (!request.trim()) throw Error('監査する問いと合格条件を標準入力に指定してください。')
  const selected = entries.map(e => e.name)
  const files = entries.map(({ name, before }) => {
    const after = source(root, name, head, selected)
    // A proposed addition can be withdrawn. Keep watching that path for later changes.
    if (ref === 'empty' && !after) throw Error('全文の監査対象が見つかりません。')
    return { name, before, after }
  })
  // If only the new spelling was supplied, an unchanged file can also be missing from git diff.
  if (process.platform === 'darwin' && head === 'worktree' && !['worktree', 'empty'].includes(ref)) {
    const added = new Set(files.filter(f => !f.before && f.after).map(f => f.name.normalize().toLowerCase()))
    if (added.size) {
      const old = git(root, ['ls-tree', '-r', '-z', '--name-only', ref]).stdout
      if (utf8.decode(old).split('\0').some(n => added.has(n.normalize().toLowerCase()) && !selected.includes(n))) {
        throw Error('改名前のパスも基点に含めてください。')
      }
    }
  }
  const sources = context.map(name => {
    const file = source(root, name, head)
    if (!file) throw Error('指定した参考資料がありません。')
    return file
  })
  const version = file => file && [file.mode, digest(file.text)]
  const manifest = { base: ref, head, scope, files: files.map(f => [f.name, version(f.before), version(f.after)]) }
  return { files, manifest, sources }
}

function difference(files, path) {
  for (const side of ['before', 'after']) {
    mkdirSync(join(path, side))
    for (const pair of files) {
      const file = pair[side]
      if (!file) continue
      const dest = join(path, side, pair.name)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, file.text, { flag: 'wx', mode: file.mode === '100755' ? 0o700 : 0o600 })
    }
  }
  const diff = git(path, ['-c', 'core.fileMode=true', 'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--', 'before', 'after'], [0, 1])
  if (!diff.status) throw Error('差分がありません。全文の監査は start --full を使ってください。')
  return utf8.decode(diff.stdout)
}

export function pack(root, dir, request, { head, context = [], only } = {}) {
  const options = { request: request.trim(), head: revision(root, head), context: [...new Set(context)].sort(), only }
  const { manifest, sources, files } = material(root, dir, options)
  const included = name => !only || only.includes(name)
  const part = files.filter(f => included(f.name))
  if (only && (!part.length || part.length !== only.length)) throw Error('--only には基点にあるパスを重複なく指定してください。')
  // All parts refer to one edition. A change to any other part invalidates this check too.
  const edition = digest(JSON.stringify(manifest))
  const scratch = mkdtempSync(join(realpathSync(dir), 'compare-'))
  let diff
  try { diff = difference(part, scratch) }
  finally { rmSync(scratch, { recursive: true, force: true }) }
  // Partial reviews are legitimate. Report uncovered paths locally, never send them implicitly.
  let omitted = 0
  if (!['worktree', 'empty'].includes(manifest.base)) {
    const revs = manifest.head === 'worktree' ? [manifest.base] : [manifest.base, manifest.head]
    const changed = git(root, ['diff', '--no-renames', '--name-only', '-z', ...revs, '--']).stdout
    const names = new Set(utf8.decode(changed).split('\0').filter(Boolean))
    if (manifest.head === 'worktree') {
      const others = git(root, ['-c', 'core.ignoreCase=false', 'ls-files', '--others', '--exclude-standard', '-z']).stdout
      for (const name of utf8.decode(others).split('\0')) if (name) names.add(name)
    }
    const selected = new Set(files.map(file => file.name))
    omitted = [...names].filter(name => !selected.has(name)).length
  }
  const packetManifest = { ...manifest, edition, total: files.length, files: manifest.files.filter(([name]) => included(name)) }
  const body = [options.request, JSON.stringify(packetManifest), diff, ...sources.map(f => '参考資料 ' + f.name + '\n' + f.text)].join('\n\n')
  if (Buffer.byteLength(body) > sizeLimit) throw Error('資料が大きすぎます。--only で関連する変更ごとに分けてください。')
  const id = digest(body)
  const path = mkdtempSync(join(realpathSync(dir), 'review-'))
  save(join(path, 'packet.txt'), body)
  save(join(path, 'packet.json'), JSON.stringify({ id, options, manifest, sources: digest(JSON.stringify(sources)) }))
  return { path, id, edition, bytes: Buffer.byteLength(body), omitted }
}

export function check(root, path) {
  const dir = dirname(realpathSync(path))
  const data = JSON.parse(readFileSync(join(path, 'packet.json'), 'utf8'))
  validateScope(data.manifest?.scope)
  const { manifest, sources } = material(root, dir, data.options)
  const body = readFileSync(join(path, 'packet.txt'), 'utf8')
  if (digest(body) !== data.id || JSON.stringify(manifest) !== JSON.stringify(data.manifest) ||
    digest(JSON.stringify(sources)) !== data.sources) throw Error('監査資料または対象版が変わりました。同じ基点から pack をやり直してください。')
  return { id: data.id, edition: digest(JSON.stringify(manifest)), only: data.options.only, scope: manifest.scope, body }
}
