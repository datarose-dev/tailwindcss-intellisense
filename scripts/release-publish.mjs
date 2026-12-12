import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

const version = process.env.RELEASE_VERSION
const sha = process.env.RELEASE_SHA
const repository = process.env.GITHUB_REPOSITORY
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version ?? '')) {
  throw new Error('RELEASE_VERSION must be a stable numeric version')
}
if (!/^[0-9a-f]{40}$/i.test(sha ?? '')) throw new Error('RELEASE_SHA must be a full commit SHA')
if (!repository) throw new Error('GITHUB_REPOSITORY is required')

const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
if (head.toLowerCase() !== sha.toLowerCase())
  throw new Error('Checked out commit does not match RELEASE_SHA')
const existingTag = execFileSync(
  'gh',
  [
    'api',
    '--paginate',
    '--jq',
    `.[] | select(.ref == "refs/tags/v${version}") | .ref`,
    `repos/${repository}/git/matching-refs/tags/v${version}`,
  ],
  { encoding: 'utf8' },
)
if (existingTag.trim()) throw new Error(`Release tag already exists: v${version}`)
const marker = JSON.parse(readFileSync('release-version.json', 'utf8'))
if (marker.version !== version)
  throw new Error(`Prepared marker version ${marker.version} does not match ${version}`)
const packages = []
for (const name of readdirSync('packages')) {
  const file = resolve('packages', name, 'package.json')
  const pkg = JSON.parse(readFileSync(file, 'utf8'))
  if (!pkg.private) {
    if (pkg.version !== version)
      throw new Error(`${pkg.name} version ${pkg.version} does not match ${version}`)
    packages.push(pkg.name)
  }
}
if (!packages.includes('vscode-tailwindcss'))
  throw new Error('Could not identify VS Code extension package')
const extensionPath = resolve('packages/vscode-tailwindcss')
const vsixes = readdirSync(extensionPath).filter((file) => file.endsWith('.vsix'))
if (vsixes.length !== 1) throw new Error(`Expected one VSIX package; found ${vsixes.length}`)
execFileSync(
  'gh',
  [
    'release',
    'create',
    `v${version}`,
    resolve(extensionPath, vsixes[0]),
    '--repo',
    repository,
    '--title',
    `v${version}`,
    '--generate-notes',
    '--target',
    sha,
  ],
  { stdio: 'inherit' },
)
