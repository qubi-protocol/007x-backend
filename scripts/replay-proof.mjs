import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const repository = 'https://github.com/qubi-protocol/protocol.git'
const revision = '1dfb060e777ef41011745008b9a9222dc17c20a6'
const snapshot = new URL('../src/v14.json', import.meta.url)
const usage = 'Usage: node scripts/replay-proof.mjs [--write] [--offline] [--result path] [path/to/qubi-checkout]'
const { values, positionals } = parseArgs({
  options: { write: { type: 'boolean' }, offline: { type: 'boolean' }, result: { type: 'string' }, help: { type: 'boolean' } },
  allowPositionals: true,
})
if (values.help) {
  console.log(usage)
  process.exit(0)
}
assert(positionals.length <= 1, usage)
assert(!values.write || !process.env.CI, 'CI must compare the checked-in result')
assert(!values.offline || positionals.length, '--offline requires a local qubi checkout and cached Cargo dependencies')
assert(Number(process.versions.node.split('.')[0]) >= 26, 'Use Node.js 26 or newer for the upstream TypeScript verifier')

function run(cwd, program, args, env = process.env) {
  return execFileSync(program, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim()
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

// Export only the pinned tree. Even a local checkout can contain untracked files
// or live under another Cargo workspace, both of which could affect the build.
function exportReplay(work) {
  const checkout = positionals.length ? resolve(positionals[0]) : join(work, 'repo')
  const git = (...args) => run(checkout, 'git', ['--no-replace-objects', '--no-optional-locks', ...args])
  if (positionals.length) {
    assert.equal(git('rev-parse', '--verify', 'HEAD'), revision, 'Unexpected qubi checkout revision')
    assert.equal(git('status', '--porcelain', '--untracked-files=no'), '', 'The qubi checkout has tracked changes')
  } else {
    mkdirSync(checkout)
    git('init', '--quiet')
    git('fetch', '--quiet', '--no-tags', '--depth=1', repository, revision)
    assert.equal(git('rev-parse', '--verify', 'FETCH_HEAD'), revision, 'Unexpected fetched revision')
  }
  const archive = join(work, 'v14.tar')
  git('archive', '--format=tar', '--output=' + archive, revision + ':research/v14')
  run(work, 'tar', ['-xf', archive])
}

function verifyFiles(directory) {
  const expected = new Set([
    'public.json', 'guest.elf', 'generic-receipt.json', 'grouped-receipt.json', 'report.json', 'receipt-shapes.json',
  ])
  const checksums = new Map()
  const manifest = readFileSync(join(directory, 'SHA256SUMS'), 'utf8')
  for (const line of manifest.trimEnd().split(/\r?\n/)) {
    const entry = /^([a-f0-9]{64})  ([\w.-]+)$/.exec(line)
    assert(entry && expected.delete(entry[2]), 'Malformed, duplicate or unexpected SHA256SUMS entry')
    const [, hash, name] = entry
    const actual = sha256(readFileSync(join(directory, name)))
    assert.equal(actual, hash, 'Checksum mismatch for ' + name)
    checksums.set(name, actual)
  }
  assert.equal(expected.size, 0, 'Incomplete SHA256SUMS')
  return checksums
}

function replay(work) {
  exportReplay(work)
  const results = join(work, 'results')
  const read = (name) => JSON.parse(readFileSync(join(results, name), 'utf8'))
  const checksums = verifyFiles(results)
  // The pinned upstream runner builds with cargo --locked, then invokes replay.ts.
  const args = ['replay/run.sh']
  if (values.offline) args.push('--offline')
  const target = join(work, 'target')
  const verified = JSON.parse(run(work, 'sh', args, {
    ...process.env,
    PATH: dirname(process.execPath) + delimiter + process.env.PATH,
    CARGO_TARGET_DIR: target,
  }))
  const fixture = read('public.json')
  const { image_id: imageId, parameters } = fixture.profile
  function receipt(arm) {
    const { accepted_primary, rejected_alternate } = verified[arm]
    assert.equal(accepted_primary, true, arm + ' primary was not accepted')
    assert.equal(rejected_alternate, true, arm + ' alternate was not rejected')
    const name = arm + '-receipt.json'
    const record = read(name)
    assert.equal(record.image_id, imageId)
    const proof = Buffer.from(record.proof, 'base64')
    const proofBytes = proof.length
    assert.equal(proofBytes, 3_051_165, 'Unexpected proof length for ' + arm)
    return { accepted_primary, rejected_alternate, proofBytes, proofSha256: sha256(proof), receiptSha256: checksums.get(name) }
  }
  const sourceHash = file => sha256(readFileSync(join(work, 'replay', file)))
  // Keep the portable statement and verifier source pins separate from host-dependent build metadata.
  const archive = {
    scope: 'archived-qubi-v14', incidentReportSha256: null,
    repository, revision,
    verifier: {
      rustSourceSha256: sourceHash('src/main.rs'), runnerSha256: sourceHash('replay.ts'),
      cargoManifestSha256: sourceHash('Cargo.toml'), cargoLockSha256: sourceHash('Cargo.lock'),
      launcherSha256: sourceHash('run.sh'), parameters,
    },
    guest: { imageId, elfSha256: checksums.get('guest.elf') },
    input: {
      publicJsonSha256: checksums.get('public.json'),
      primaryJsonSha256: sha256(JSON.stringify(fixture.primary)),
      alternateJsonSha256: sha256(JSON.stringify(fixture.alternate)),
    },
    generic: receipt('generic'), grouped: receipt('grouped'),
  }
  assert.notEqual(archive.input.primaryJsonSha256, archive.input.alternateJsonSha256)
  return {
    archive, executableSha256: sha256(readFileSync(join(target, 'release', 'qubi-v14-public-replay'))),
    rustc: run(work, 'rustc', ['-Vv']), node: process.version,
    backendRevision: process.env.GITHUB_SHA ?? null, workflowRun: process.env.GITHUB_RUN_ID ?? null,
  }
}

const work = mkdtempSync(join(tmpdir(), 'qubi-v14-'))
try {
  const result = replay(work)
  const output = JSON.stringify(result.archive, null, 2) + '\n'
  if (values.write) {
    writeFileSync(snapshot, output)
  } else {
    assert.equal(readFileSync(snapshot, 'utf8'), output, 'Published V14 snapshot differs from the native replay')
  }
  const json = JSON.stringify(result, null, 2) + '\n'
  if (values.result) writeFileSync(values.result, json)
  process.stdout.write(json)
} finally {
  rmSync(work, { recursive: true, force: true })
}
