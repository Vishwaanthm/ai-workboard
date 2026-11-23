// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { afterAll, describe, expect, it } from 'vitest'
import { LAMBDA_DIR, buildZip, collectEntries, crc32, packageLambda } from '../../../scripts/package-lab-session.mjs'

const scratch = mkdtempSync(join(tmpdir(), 'lab-zip-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

// Minimal zip reader (central directory) so the test checks the real bytes.
function readZip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const files = {}
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50)
    const method = buf.readUInt16LE(p + 10)
    const crc = buf.readUInt32LE(p + 16)
    const packedSize = buf.readUInt32LE(p + 20)
    const size = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOffset = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    const localNameLen = buf.readUInt16LE(localOffset + 26)
    const localExtraLen = buf.readUInt16LE(localOffset + 28)
    const start = localOffset + 30 + localNameLen + localExtraLen
    const data = inflateRawSync(buf.subarray(start, start + packedSize))
    files[name] = { data, method, crc, size }
    p += 46 + nameLen + extraLen + commentLen
  }
  return files
}

describe('lab-session zip packager', () => {
  const out = join(scratch, 'lab-session.zip')
  const result = packageLambda({ out })
  const zip = readZip(readFileSync(out))

  it('uses forward-slash entry names only', () => {
    const names = Object.keys(zip)
    expect(names.length).toBeGreaterThan(5)
    for (const name of names) {
      expect(name).not.toContain('\\')
      expect(name.startsWith('/')).toBe(false)
    }
    expect(names).toContain('index.mjs')
    expect(names).toContain('package.json')
    expect(names).toContain('src/handler.mjs')
    expect(result.files).toEqual(names.sort())
  })

  it('has no tests, helpers, dist, node_modules or README inside', () => {
    for (const name of Object.keys(zip)) {
      expect(name).not.toMatch(/(^|\/)(test|dist|node_modules)(\/|$)/)
      expect(name).not.toMatch(/\.test\.|fake-|helpers|README/)
      expect(name).toMatch(/^(index\.mjs|package\.json|src\/[A-Za-z]+\.mjs)$/)
    }
  })

  it('stores the exact source bytes with correct sizes and checksums', () => {
    for (const entry of collectEntries()) {
      const stored = zip[entry.name]
      expect(stored, entry.name).toBeDefined()
      expect(stored.method).toBe(8)
      expect(Buffer.compare(stored.data, entry.data)).toBe(0)
      expect(stored.size).toBe(entry.data.length)
      expect(stored.crc).toBe(crc32(entry.data))
    }
  })

  it('computes CRC-32 correctly', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926)
    expect(crc32(Buffer.alloc(0))).toBe(0)
  })

  it('is deterministic', () => {
    const a = buildZip(collectEntries())
    const b = buildZip(collectEntries())
    expect(Buffer.compare(a, b)).toBe(0)
  })

  it('rejects backslash and absolute names', () => {
    expect(() => buildZip([{ name: 'src\\a.mjs', data: Buffer.from('x') }])).toThrow()
    expect(() => buildZip([{ name: '/a.mjs', data: Buffer.from('x') }])).toThrow()
  })

  it('writes the default output under backend/lab-session/dist (never the site dist)', () => {
    expect(LAMBDA_DIR.replace(/\\/g, '/')).toMatch(/backend\/lab-session$/)
  })

  it('the packaged handler is importable from the extracted layout and needs no node_modules', () => {
    // Every relative import in the zip resolves to a file that is in the zip.
    const names = new Set(Object.keys(zip))
    for (const [name, { data }] of Object.entries(zip)) {
      if (!name.endsWith('.mjs')) continue
      const text = data.toString('utf8')
      for (const m of text.matchAll(/from\s+'(\.[^']+)'|import\(\s*'(\.[^']+)'\s*\)/g)) {
        const spec = m[1] ?? m[2]
        const base = name.includes('/') ? name.slice(0, name.lastIndexOf('/') + 1) : ''
        const resolved = new URL(spec, `file:///${base}`).pathname.slice(1)
        expect(names.has(resolved), `${name} imports ${spec}`).toBe(true)
      }
      // The only bare imports allowed are node: built-ins and the two runtime-bundled SDK clients.
      for (const m of text.matchAll(/from\s+'([^.'][^']*)'|import\(\s*'([^.'][^']*)'\s*\)/g)) {
        const spec = m[1] ?? m[2]
        expect(spec).toMatch(/^(node:[a-z:/_]+|@aws-sdk\/client-(sts|dynamodb))$/)
      }
    }
    expect(JSON.parse(zip['package.json'].data.toString('utf8')).dependencies).toBeUndefined()
  })

  it('the CLI entry point writes the zip and lists its files', () => {
    const script = join(LAMBDA_DIR, '..', '..', 'scripts', 'package-lab-session.mjs')
    const text = execFileSync(process.execPath, [script], { encoding: 'utf8' })
    expect(text).toMatch(/Wrote .*lab-session\.zip/)
    expect(text).toContain('src/handler.mjs')
  })
})
