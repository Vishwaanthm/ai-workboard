// Builds backend/lab-session/dist/lab-session.zip for the Lambda. Zero dependencies: a small zip writer
// on node:zlib. Entry names use forward slashes, tests and dist are left out, timestamps are fixed, so
// the same sources always give the same bytes.
//
//   node scripts/package-lab-session.mjs
//
// Nothing is uploaded or deployed here.

import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { deflateRawSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
export const LAMBDA_DIR = resolve(here, '..', 'backend', 'lab-session')
export const ZIP_PATH = join(LAMBDA_DIR, 'dist', 'lab-session.zip')

// Only these go into the zip: the entry file, package.json (for "type": "module") and the sources.
const INCLUDE_TOP = new Set(['index.mjs', 'package.json'])
const INCLUDE_DIRS = new Set(['src'])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(buf) {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

// 1980-01-01 00:00:00 in DOS date and time form.
const DOS_TIME = 0
const DOS_DATE = 0x21

// entries: [{ name: "src/a.mjs", data: Buffer }]. Names must already use forward slashes.
export function buildZip(entries) {
  const files = []
  const central = []
  let offset = 0
  for (const entry of [...entries].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.name.includes('\\') || entry.name.startsWith('/')) throw new Error(`bad zip entry name: ${entry.name}`)
    const name = Buffer.from(entry.name, 'utf8')
    const raw = Buffer.from(entry.data)
    const packed = deflateRawSync(raw, { level: 9 })
    const crc = crc32(raw)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x0800, 6) // flags: UTF-8 names
    local.writeUInt16LE(8, 8) // deflate
    local.writeUInt16LE(DOS_TIME, 10)
    local.writeUInt16LE(DOS_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)

    const dir = Buffer.alloc(46)
    dir.writeUInt32LE(0x02014b50, 0)
    dir.writeUInt16LE(0x031e, 4) // made by: Unix, spec 3.0
    dir.writeUInt16LE(20, 6)
    dir.writeUInt16LE(0x0800, 8)
    dir.writeUInt16LE(8, 10)
    dir.writeUInt16LE(DOS_TIME, 12)
    dir.writeUInt16LE(DOS_DATE, 14)
    dir.writeUInt32LE(crc, 16)
    dir.writeUInt32LE(packed.length, 20)
    dir.writeUInt32LE(raw.length, 24)
    dir.writeUInt16LE(name.length, 28)
    dir.writeUInt16LE(0, 30) // extra
    dir.writeUInt16LE(0, 32) // comment
    dir.writeUInt16LE(0, 34) // disk
    dir.writeUInt16LE(0, 36) // internal attrs
    dir.writeUInt32LE(((0o100644 << 16) >>> 0), 38) // external attrs: regular file, mode 644
    dir.writeUInt32LE(offset, 42)

    files.push(local, name, packed)
    central.push(dir, name)
    offset += local.length + name.length + packed.length
  }
  const centralBuf = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...files, centralBuf, end])
}

function walk(dir, out) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (name.endsWith('.mjs')) out.push(full)
  }
}

// The files that go into the zip, as { name, data } with forward-slash names.
export function collectEntries(root = LAMBDA_DIR) {
  const paths = []
  for (const name of readdirSync(root)) {
    const full = join(root, name)
    const isDir = statSync(full).isDirectory()
    if (isDir && INCLUDE_DIRS.has(name)) walk(full, paths)
    else if (!isDir && INCLUDE_TOP.has(name)) paths.push(full)
  }
  return paths.map((full) => ({
    name: relative(root, full).split(sep).join('/'),
    data: readFileSync(full),
  }))
}

export function packageLambda({ root = LAMBDA_DIR, out = ZIP_PATH } = {}) {
  const entries = collectEntries(root)
  const zip = buildZip(entries)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, zip)
  return { out, bytes: zip.length, files: entries.map((e) => e.name).sort() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = packageLambda()
  console.log(`Wrote ${result.out} (${result.bytes} bytes, ${result.files.length} files)`)
  for (const name of result.files) console.log(`  ${name}`)
}
