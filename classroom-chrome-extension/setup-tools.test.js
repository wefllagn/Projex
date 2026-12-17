import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const extension = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(extension, '..')
const read = relative => readFileSync(path.join(root, relative), 'utf8')

test('fresh-machine guide and synthetic smoke projects are shipped', () => {
  assert.match(read('classroom-chrome-extension/README.md'), /SETUP_WINDOWS_WSL\.md/)
  assert.match(read('classroom-chrome-extension/SETUP_WINDOWS_WSL.md'), /verify-isolation\.sh/)
  assert.match(read('classroom-chrome-extension/fixtures/single-file/Main.java'), /Origin single-file smoke: 13/)
  assert.match(read('classroom-chrome-extension/fixtures/console-project/Main.java'), /Sum\.add\(8, 5\)/)
  assert.match(read('classroom-chrome-extension/fixtures/swing-project/Main.java'), /Accepted: /)
  assert.ok(existsSync(path.join(root, 'classroom-chrome-extension/fixtures/console-project/Sum.java')))
})

test('GUI isolation verifier requires explicit immutable image IDs', { skip: process.platform !== 'linux' }, () => {
  const script = path.join(root, 'server/src/scripts/verify-java-gui-isolation.py')
  const missing = spawnSync('python3', [script], { encoding: 'utf8' })
  assert.notEqual(missing.status, 0)
  assert.match(missing.stderr, /--java-image/)
  const invalid = spawnSync('python3', [script, '--java-image', 'origin-gui:latest', '--display-image', 'sha256:' + 'a'.repeat(64)], { encoding: 'utf8' })
  assert.notEqual(invalid.status, 0)
  assert.match(invalid.stderr, /immutable sha256/)
})

test('GUI image builder rejects a mutable base before invoking Docker', { skip: process.platform !== 'linux' }, () => {
  const script = path.join(root, 'deploy/pilot/build-java-gui-images.sh')
  const result = spawnSync('bash', [script, 'eclipse-temurin:17-jdk-jammy'], { encoding: 'utf8' })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /verified digest/)
})

test('tester helper rejects missing extension origin and verifier helper rejects mutable image', { skip: process.platform !== 'linux' }, () => {
  const start = spawnSync('bash', [path.join(extension, 'scripts/start-local-tester.sh')], {
    encoding: 'utf8', env: { ...process.env, CLASSROOM_TESTER_EXTENSION_ORIGIN: '' },
  })
  assert.notEqual(start.status, 0)
  assert.match(start.stderr, /exact CLASSROOM_TESTER_EXTENSION_ORIGIN/)
  const verify = spawnSync('bash', [path.join(extension, 'scripts/verify-isolation.sh')], {
    encoding: 'utf8', env: { ...process.env, JAVA_DOCKER_IMAGE: 'origin-java:latest' },
  })
  assert.notEqual(verify.status, 0)
  assert.match(verify.stderr, /immutable local sha256 image ID/)
})
