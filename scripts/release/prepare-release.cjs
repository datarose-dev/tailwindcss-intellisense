const fs = require('node:fs')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')

const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

function parseVersion(version) {
  if (!versionPattern.test(version || '')) throw new Error(`Invalid stable version: ${version}`)
  return version.split('.').map(Number)
}

function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return 0
}

function nextVersion(current, bump) {
  const [major, minor, patch] = parseVersion(current)
  if (bump === 'patch') return `${major}.${minor}.${patch + 1}`
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  if (bump === 'major') return `${major + 1}.0.0`
  throw new Error(`Invalid release bump: ${bump}`)
}

function selectVersion(current, bump, explicit) {
  const version = explicit || nextVersion(current, bump)
  parseVersion(version)
  if (compareVersions(version, current) <= 0) {
    throw new Error(`Release version ${version} must be greater than current ${current}`)
  }
  return version
}

function readPublicPackages(root) {
  return fs
    .readdirSync(path.join(root, 'packages'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(root, 'packages', entry.name, 'package.json'))
    .filter((file) => fs.existsSync(file))
    .map((file) => ({ file, pkg: JSON.parse(fs.readFileSync(file, 'utf8')) }))
    .filter(({ pkg }) => !pkg.private)
}

function run(command, args) {
  execFileSync(command, args, { stdio: 'inherit' })
}

function checkedOutput(command, args) {
  return execFileSync(command, args, { encoding: 'utf8' }).trim()
}

function rejectIfExists(command, args, description) {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.status === 0) throw new Error(`${description} already exists`)
  if (result.status !== 0 && result.status !== 1 && result.status !== 2) {
    throw new Error(result.stderr || `Could not check ${description}`)
  }
}

async function prepare({ root = path.resolve(__dirname, '../..'), env = process.env } = {}) {
  const packages = readPublicPackages(root)
  const extension = packages.find(({ pkg }) => pkg.name === 'vscode-tailwindcss')
  if (!extension) throw new Error('Public VS Code extension manifest not found')
  if (packages.length === 0) throw new Error('No public package manifests found')
  for (const { pkg } of packages) {
    parseVersion(pkg.version)
    if (pkg.version !== extension.pkg.version) {
      throw new Error(`Public workspace versions are not synchronized: ${pkg.name}@${pkg.version}`)
    }
  }

  const version = selectVersion(
    extension.pkg.version,
    env.RELEASE_BUMP || 'patch',
    env.RELEASE_VERSION,
  )
  const repository = env.GITHUB_REPOSITORY
  if (!repository) throw new Error('GITHUB_REPOSITORY is required')
  const branch = `release/v${version}`
  const pendingReleasePrs = checkedOutput('gh', [
    'api',
    '--paginate',
    '--jq',
    '.[] | select(.base.ref == "master" and (.head.ref | startswith("release/v"))) | .number',
    `repos/${repository}/pulls?state=open&base=master&per_page=100`,
  ])
  if (pendingReleasePrs) {
    throw new Error(
      `Pending release preparation PR(s) must be merged or closed first: ${pendingReleasePrs}`,
    )
  }
  rejectIfExists(
    'git',
    ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`],
    `Branch ${branch}`,
  )
  rejectIfExists(
    'git',
    ['ls-remote', '--exit-code', '--heads', 'origin', branch],
    `Branch ${branch}`,
  )
  const ref = `refs/tags/v${version}`
  const existingTag = checkedOutput('gh', [
    'api',
    '--paginate',
    '--jq',
    `.[] | select(.ref == "${ref}") | .ref`,
    `repos/${repository}/git/matching-refs/tags/v${version}`,
  ])
  if (existingTag) throw new Error(`Tag v${version} already exists`)
  const existingRelease = checkedOutput('gh', [
    'api',
    '--paginate',
    '--jq',
    `.[] | select(.tag_name == "v${version}") | .tag_name`,
    `repos/${repository}/releases?per_page=100`,
  ])
  if (existingRelease) throw new Error(`Release v${version} already exists`)

  run('git', ['config', 'user.name', 'github-actions[bot]'])
  run('git', ['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com'])
  run('git', ['switch', '-c', branch])
  run('pnpm', ['run', 'version-packages', version])
  fs.writeFileSync(
    path.join(root, 'release-version.json'),
    `${JSON.stringify({ version }, null, 2)}\n`,
  )
  const manifestPaths = packages.map(({ file }) => path.relative(root, file))
  run('git', ['add', '--', ...manifestPaths, 'release-version.json'])
  run('git', ['commit', '-m', `chore(release): ${version}`])
  run('gh', ['auth', 'setup-git', '--hostname', 'github.com'])
  run('git', [
    'push',
    `--force-with-lease=refs/heads/${branch}:`,
    'origin',
    `HEAD:refs/heads/${branch}`,
  ])
  try {
    run('gh', [
      'pr',
      'create',
      '--repo',
      repository,
      '--base',
      'master',
      '--head',
      branch,
      '--title',
      `chore(release): ${version}`,
      '--body',
      `Synchronize all public package versions to ${version}.`,
    ])
  } catch (error) {
    console.error(
      `Release branch was pushed. Create its PR manually: https://github.com/${repository}/compare/master...${branch}?expand=1`,
    )
    throw error
  }
  return version
}

if (require.main === module) {
  prepare().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}

module.exports = {
  compareVersions,
  nextVersion,
  parseVersion,
  prepare,
  readPublicPackages,
  selectVersion,
}
