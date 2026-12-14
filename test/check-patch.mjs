// 核对 cordis.patch.yml 中引用的每个 @deepseek-ai/* 模块及其子路径导出在本地 DSH app.asar 中真实存在，
// 避免因版本升级移除包或子路径导出导致预设加载失败。
// 用法：node test/check-patch.mjs [--asar <path>]

import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const bundleRoot = join(here, '..')

const ASAR_CANDIDATES = [
  process.env.DSH_APP_ASAR,
  'D:/Program/deepseek harness desktop/resources/app.asar',
  'C:/Program Files/DeepSeek Harness/resources/app.asar',
  '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar',
].filter(Boolean)

function findAsar(argv) {
  const i = argv.indexOf('--asar')
  if (i >= 0 && argv[i + 1]) return argv[i + 1]
  return ASAR_CANDIDATES.find((p) => existsSync(p))
}

function readAsarPackageExports(asarPath) {
  const fd = readFileSync(asarPath, { flag: 'r' })
  const headerSize = fd.readUInt32LE(4)
  const strlen = fd.readUInt32LE(12)
  const base = 8 + headerSize
  const header = JSON.parse(fd.subarray(16, 16 + strlen).toString('utf8'))
  const packages = new Map()

  const walk = (node, prefix) => {
    for (const [name, entry] of Object.entries(node ?? {})) {
      const p = prefix ? `${prefix}/${name}` : name
      if (entry.files) {
        walk(entry.files, p)
      } else if (p.endsWith('/package.json')) {
        const m = /\/node_modules\/((?:@[^/]+\/)?[^/]+)\/package\.json$/.exec(`/${p}`)
        if (!m || entry.unpacked) continue
        try {
          const offset = base + Number(entry.offset)
          const pkg = JSON.parse(fd.subarray(offset, offset + entry.size).toString('utf8'))
          packages.set(m[1], pkg)
        } catch {}
      }
    }
  }
  walk(header.files, '')
  return packages
}

function splitModuleSpecifier(spec) {
  if (spec.startsWith('@')) {
    const parts = spec.split('/')
    const pkg = parts.slice(0, 2).join('/')
    const subpath = parts.length > 2 ? `./${parts.slice(2).join('/')}` : '.'
    return { pkg, subpath }
  }
  const idx = spec.indexOf('/')
  if (idx < 0) return { pkg: spec, subpath: '.' }
  return { pkg: spec.slice(0, idx), subpath: `./${spec.slice(idx + 1)}` }
}

function hasExport(pkgJson, subpath) {
  if (subpath === '.') return true
  const ex = pkgJson?.exports
  if (!ex || typeof ex !== 'object') return false
  if (Object.hasOwn(ex, subpath)) return true
  for (const key of Object.keys(ex)) {
    if (key.endsWith('/*')) {
      const prefix = key.slice(0, -1)
      if (subpath.startsWith(prefix)) return true
    }
  }
  return false
}

function referencedNames(yaml) {
  const out = new Set()
  for (const line of yaml.split(/\r?\n/)) {
    const m = /^\s*-?\s*name:\s*["']?([^\s"']+)["']?\s*$/.exec(line)
    if (!m) continue
    const value = m[1]
    if (value.startsWith('@') && value.includes('/')) out.add(value)
    else if (/^[a-z][a-z0-9-]*$/.test(value) && (value.startsWith('dsh-') || value.startsWith('cordis'))) {
      out.add(value)
    }
  }
  return out
}

const asar = findAsar(process.argv.slice(2))
if (!asar) {
  console.log('[check-patch] SKIP：没找到 app.asar（用 --asar <path> 或 DSH_APP_ASAR 指定）')
  process.exit(0)
}

const packages = readAsarPackageExports(asar)
const referenced = referencedNames(readFileSync(join(bundleRoot, 'cordis.patch.yml'), 'utf8'))
const local = new Set(['dsh-astrbot-plugin-dev'])

const missing = []
for (const spec of [...referenced].sort()) {
  if (local.has(spec) || spec.startsWith('cordis:')) {
    console.log(`  · ${spec}`)
    continue
  }
  const { pkg, subpath } = splitModuleSpecifier(spec)
  const pkgJson = packages.get(pkg)
  const ok = pkgJson !== undefined && hasExport(pkgJson, subpath)
  console.log(`  ${ok ? '✓' : '✗'} ${spec}`)
  if (!ok) missing.push(spec)
}

if (missing.length > 0) {
  console.error('\n[check-patch] ❌ 以下模块或子路径在 asar 中不存在：')
  for (const item of missing) console.error(`  - ${item}`)
  process.exit(1)
}

console.log('\n[check-patch] OK：所有引用模块及子路径导出均存在')
