import { spawnSync } from 'node:child_process'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const version = process.env.RELEASE_VERSION
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version ?? '')) {
  throw new Error('RELEASE_VERSION must be a stable numeric version')
}

const branch = `release/${version}`
const localBranch = spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])
if (localBranch.status === 0) throw new Error(`Local branch already exists: ${branch}`)
if (localBranch.status !== 1) throw new Error('Could not check local branch')
const remoteBranch = spawnSync('git', ['ls-remote', '--exit-code', '--heads', 'origin', branch], {
  encoding: 'utf8',
})
if (remoteBranch.status === 0) throw new Error(`Remote branch already exists: ${branch}`)
if (remoteBranch.status !== 2)
  throw new Error(remoteBranch.stderr || 'Could not check remote branch')

execFileSync('git', ['config', 'user.name', 'github-actions[bot]'])
execFileSync('git', [
  'config',
  'user.email',
  '41898282+github-actions[bot]@users.noreply.github.com',
])
execFileSync('git', ['switch', '-c', branch], { stdio: 'inherit' })
execFileSync('pnpm', ['run', 'version-packages', version], { stdio: 'inherit' })
writeFileSync('release-version.json', `${JSON.stringify({ version }, null, 2)}\n`)
const manifests = readdirSync('packages')
  .map((name) => resolve('packages', name, 'package.json'))
  .filter((file) => {
    try {
      return !JSON.parse(readFileSync(file, 'utf8')).private
    } catch {
      return false
    }
  })
execFileSync('git', ['add', '--', ...manifests, 'release-version.json'], { stdio: 'inherit' })
execFileSync('git', ['commit', '-m', `chore(release): ${version}`], { stdio: 'inherit' })
execFileSync('gh', ['auth', 'setup-git'], { stdio: 'inherit' })
execFileSync(
  'git',
  ['push', '--force-with-lease=refs/heads/' + branch + ':', 'origin', `HEAD:refs/heads/${branch}`],
  {
    stdio: 'inherit',
  },
)
execFileSync(
  'gh',
  [
    'pr',
    'create',
    '--repo',
    process.env.GITHUB_REPOSITORY,
    '--base',
    'master',
    '--head',
    branch,
    '--title',
    `chore(release): ${version}`,
    '--body',
    `Synchronize all public workspace manifests to ${version}.`,
  ],
  { stdio: 'inherit' },
)
