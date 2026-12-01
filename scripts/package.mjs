// Pack dist/ + theme.json (+ preview.png when present) into theme.tar.gz, the
// layout monitor's panel installs: <themes>/<short>/{theme.json,dist/,preview.png}.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'

const manifest = JSON.parse(readFileSync('theme.json', 'utf8'))
for (const key of ['name', 'short', 'description', 'version', 'author', 'url']) {
  if (typeof manifest[key] !== 'string') throw new Error(`theme.json: "${key}" must be a string`)
}
if (!/^[A-Za-z0-9_-]+$/.test(manifest.short)) throw new Error('theme.json: "short" may only hold letters, digits, - and _')
if (!existsSync('dist/index.html')) throw new Error('dist/index.html is missing: run npm run build first')

const files = ['dist', 'theme.json', ...(existsSync('preview.png') ? ['preview.png'] : [])]
execFileSync('tar', ['-czf', 'theme.tar.gz', ...files], { stdio: 'inherit' })

const size = statSync('theme.tar.gz').size
const MiB = 1024 * 1024
if (size > 32 * MiB) throw new Error(`theme.tar.gz is ${(size / MiB).toFixed(1)} MiB; the hub accepts at most 32 MiB`)
console.log(`theme.tar.gz  ${(size / MiB).toFixed(2)} MiB  (${files.join(', ')})  short=${manifest.short} version=${manifest.version}`)
