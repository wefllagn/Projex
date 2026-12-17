import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { manifestHash, parseProjectRequest, validateProjectPath, MAX_PROJECT_FILES } from './project-contract.js'

function file(relativePath: string, source: string) {
  const bytes = Buffer.from(source)
  return { relativePath, sourceBase64: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length }
}
function request(files = [file('src/com/student/Main.java', 'package com.student; public class Main {}')]) {
  return { files: files.map(({ size: _size, ...rest }) => rest), manifestSha256: manifestHash(files),
    mainClass: 'com.student.Main', stdin: '' }
}

describe('project tester contract', () => {
  it('accepts exact UTF-8 source bytes, nested paths, and deterministic manifest', () => {
    const files = [file('src/com/student/Main.java', 'package com.student; public class Main {}'),
      file('src/com/student/Helper.java', 'package com.student; class Helper { String s="é"; }')]
    expect(parseProjectRequest(request(files))).toMatchObject({ files: [{ relativePath: files[0].relativePath },
      { relativePath: files[1].relativePath }], mainClass: 'com.student.Main' })
    expect(manifestHash(files)).toBe(manifestHash([...files].reverse()))
  })
  it('rejects unsafe paths, collisions, malformed input, and mismatched hashes', () => {
    for (const unsafe of ['../Main.java', '/Main.java', 'C:/Main.java', 'src\\Main.java',
      'src//Main.java', 'src/./Main.java', 'src/.hidden/Main.java', `${'a/'.repeat(8)}Main.java`]) {
      expect(() => validateProjectPath(unsafe)).toThrow()
    }
    expect(() => parseProjectRequest(request([file('Main.java', 'class Main {}'), file('main.java', 'class main {}')]))).toThrow(/duplicate/)
    expect(() => parseProjectRequest({ ...request(), manifestSha256: '0'.repeat(64) })).toThrow(/changed/)
    expect(() => parseProjectRequest({ ...request(), files: [{ ...request().files[0], sha256: '0'.repeat(64) }] })).toThrow(/changed/)
    expect(() => parseProjectRequest({ ...request(), unexpected: true })).toThrow()
    expect(() => parseProjectRequest({ ...request(), mainClass: 'Main;Other' })).toThrow()
    expect(() => parseProjectRequest({ ...request(), stdin: 'x'.repeat(20_001) })).toThrow(/20,000/)
    expect(() => parseProjectRequest(request(Array.from({ length: MAX_PROJECT_FILES + 1 }, (_, i) => file(`C${i}.java`, `class C${i} {}`))))).toThrow()
  })
  it('rejects invalid UTF-8, oversized files, and oversized projects', () => {
    const invalid = file('Main.java', 'x')
    invalid.sourceBase64 = Buffer.from([0xff]).toString('base64')
    invalid.sha256 = createHash('sha256').update(Buffer.from([0xff])).digest('hex')
    expect(() => parseProjectRequest(request([invalid]))).toThrow(/UTF-8/)
    const binary = file('Main.java', 'x')
    binary.sourceBase64 = Buffer.from([0x41, 0x01, 0x42]).toString('base64')
    binary.sha256 = createHash('sha256').update(Buffer.from([0x41, 0x01, 0x42])).digest('hex')
    binary.size = 3
    expect(() => parseProjectRequest(request([binary]))).toThrow(/binary/)
    expect(() => parseProjectRequest(request([file('Main.java', 'x'.repeat(100 * 1024 + 1))]))).toThrow()
    expect(() => parseProjectRequest(request(Array.from({ length: 6 }, (_, i) => file(`C${i}.java`, 'x'.repeat(100 * 1024)))))).toThrow(/512 KiB/)
  })
})
