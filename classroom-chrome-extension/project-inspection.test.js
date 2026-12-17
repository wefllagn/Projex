import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectProjectFolder, PROJECT_PROVENANCE_NOTICE, renderProjectSelection, validateRelativePath } from './project-inspection.js'
import { buildProjectRequest } from './tester-client.js'

function file(path, text) {
  const bytes = new TextEncoder().encode(text)
  return { name: path.split('/').at(-1), webkitRelativePath: path, size: bytes.length,
    arrayBuffer: async () => bytes.buffer }
}

test('folder selection preserves nested Java paths, hashes exact bytes and excludes non-Java files', async () => {
  const selection = await inspectProjectFolder([
    file('StudentProject/src/main/java/com/student/Main.java', 'package com.student; public class Main {}'),
    file('StudentProject/src/main/java/com/student/Helper.java', 'package com.student; class Helper {}'),
    file('StudentProject/README.md', 'ignored'),
  ])
  assert.equal(selection.folder, 'StudentProject')
  assert.equal(selection.fileCount, 2)
  assert.equal(selection.ignoredCount, 1)
  assert.deepEqual(selection.files.map(item => item.relativePath), [
    'src/main/java/com/student/Helper.java', 'src/main/java/com/student/Main.java'])
  const body = buildProjectRequest(selection, 'com.student.Main', 'hello\n')
  assert.equal(body.files.length, 2)
  assert.equal(body.manifestSha256, selection.manifestSha256)
  assert.equal(Buffer.from(body.files[1].sourceBase64, 'base64').toString('utf8'), 'package com.student; public class Main {}')
  const elements = Object.fromEntries(['filename', 'size', 'sha256', 'source', 'provenance', 'excluded'].map(key => [key, { textContent: '' }]))
  renderProjectSelection(selection, elements)
  assert.equal(elements.provenance.textContent, PROJECT_PROVENANCE_NOTICE)
  assert.match(elements.excluded.textContent, /1 non-Java/)
  assert.match(elements.source.textContent, /src\/main\/java\/com\/student\/Main.java/)
})

test('folder selection rejects path traversal, collisions, excess files and invalid source', async () => {
  for (const path of ['Project/../Main.java', 'Project/C:\\Main.java', 'Project/.hidden/Main.java',
    'Project/a//Main.java', 'Project/a/./Main.java', `Project/${'a/'.repeat(8)}Main.java`]) {
    await assert.rejects(inspectProjectFolder([file(path, 'class Main {}')]))
  }
  await assert.rejects(inspectProjectFolder([file('Project/Main.java', 'class Main {}'), file('Project/main.java', 'class main {}')]), /duplicate/)
  await assert.rejects(inspectProjectFolder(Array.from({ length: 33 }, (_, i) => file(`Project/C${i}.java`, `class C${i} {}`))), /32/)
  const invalid = file('Project/Main.java', 'x')
  invalid.arrayBuffer = async () => new Uint8Array([0xff]).buffer
  await assert.rejects(inspectProjectFolder([invalid]), /UTF-8/)
  await assert.rejects(inspectProjectFolder([file('Project/README.md', 'text')]), /no Java/)
  await assert.rejects(inspectProjectFolder([file('Project/Main.java', 'x'.repeat(100 * 1024 + 1))]), /100 KiB/)
  await assert.rejects(inspectProjectFolder(Array.from({ length: 6 }, (_, i) => file(`Project/C${i}.java`, 'x'.repeat(100 * 1024)))), /512 KiB/)
  const binary = file('Project/Main.java', 'a')
  binary.arrayBuffer = async () => new Uint8Array([1]).buffer
  await assert.rejects(inspectProjectFolder([binary]), /binary/)
  assert.throws(() => validateRelativePath('C:/Main.java'))
  assert.throws(() => validateRelativePath(`${'a'.repeat(236)}.java`))
})

test('Main class is explicit and optional stdin remains bounded', async () => {
  const selection = await inspectProjectFolder([file('P/Main.java', 'class Main {}')])
  assert.throws(() => buildProjectRequest(selection, ''), /Enter the Main class/)
  assert.throws(() => buildProjectRequest(selection, 'Main;Other'), /Enter the Main class/)
  assert.throws(() => buildProjectRequest(selection, 'Main', 'x'.repeat(20_001)), /20,000/)
})
