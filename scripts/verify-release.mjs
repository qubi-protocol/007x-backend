// This file travels with each consumer. The trust root is GitHub's signing
// identity and the release pinned by the checkout, never an archive's contents.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const repo = 'qubi-protocol/007x'
const workflow = repo + '/.github/workflows/release.yml'
const digest = value => createHash('sha256').update(value).digest('hex')
export function verifyArchives(manifest, read, pin) {
  assert.match(manifest.source, /^[0-9a-f]{40}$/)
  assert.match(manifest.tag, /^v[0-9]+\.[0-9]+\.[0-9]+$/)
  assert.equal(manifest.workflow, workflow)
  assert.equal(manifest.repository, repo)
  assert.equal(manifest.source, pin.source, 'Stale protocol revision')
  assert.equal(manifest.tag, pin.tag, 'Stale tag')
  for (const name of ['core.tgz', 'sdk.tgz']) {
    assert.equal(digest(read(name)), manifest.sha256[name], 'Unexpected package bytes in ' + name)
  }
  assert.equal(digest(read('recovery.wasm')), manifest.sha256['recovery.wasm'], 'Unexpected Wasm bytes')
}
export function verify(dir, pin, installed) {
  const file = join(dir, 'manifest.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(digest(readFileSync(file)), pin.manifestSha256, 'Unexpected manifest digest')
  assert.match(pin.source, /^[a-f0-9]{40}$/)
  assert.match(pin.tag, /^v[0-9]+\.[0-9]+\.[0-9]+$/)
  execFileSync('gh', ['attestation', 'verify', file, '--repo', repo,
    '--bundle', join(dir, 'manifest.sigstore.json'), '--signer-workflow', workflow,
    '--source-digest', pin.source, '--source-ref', 'refs/tags/' + pin.tag,
    '--deny-self-hosted-runners'], { stdio: 'inherit' })
  const read = name => readFileSync(join(dir, name))
  // Authenticate the archives before opening them. Check the JS actually packaged.
  for (const name of ['core.tgz', 'sdk.tgz']) assert.equal(digest(read(name)), manifest.sha256[name])
  const extract = (pkg, path) => execFileSync('tar', ['-xOf', join(dir, pkg + '.tgz'), 'package/' + path])
  const js = extract('core', 'dist/engine-bytes.js').toString()
  const wasm = Buffer.from(js.match(/export const engineBytes = '([A-Za-z0-9+/]+=*)'/)?.[1] ?? '', 'base64')
  assert(WebAssembly.validate(wasm))
  verifyArchives(manifest, name => name === 'recovery.wasm' ? wasm : read(name), pin)
  if (existsSync(join(dir, 'recovery.wasm'))) assert.deepEqual(wasm, read('recovery.wasm'))
  if (installed) {
    assert.equal(digest(installed), manifest.sha256['recovery.wasm'], 'Unexpected instantiated bytes')
    for (const pkg of ['core', 'sdk']) {
      const root = 'node_modules/@qubi-protocol/007x' + (pkg === 'core' ? '-core' : '')
      for (const path of execFileSync('tar', ['-tzf', join(dir, pkg + '.tgz')], { encoding: 'utf8' }).split('\n')) {
        if (!/^package\/(?:dist\/[\w./-]+\.js|package\.json)$/.test(path)) continue
        const relative = path.slice(8)
        assert.equal(digest(readFileSync(join(root, relative))), digest(extract(pkg, relative)), path)
      }
    }
  }
  console.log('Authenticated', pin.tag, manifest.source, 'WASM', digest(wasm))
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const dir = process.argv[2] ?? 'vendor'
  const pin = JSON.parse(readFileSync(process.argv[3] ?? 'release.lock.json', 'utf8'))
  verify(dir, pin)
  if (process.argv.includes('--installed')) {
    const { loadedEngineBytes } = await import('@qubi-protocol/007x-core')
    verify(dir, pin, loadedEngineBytes())
  }
}
