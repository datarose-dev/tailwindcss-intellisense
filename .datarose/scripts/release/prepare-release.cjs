const fs = require('node:fs')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const { parseVersion, resolveNextVersion } = require('./version.cjs')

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

function readForkReleaseHistory(repository) {
  const output = checkedOutput('gh', [
    'api',
    '--paginate',
    '--jq',
    '.[] | [.tag_name, (.draft | tostring), (.prerelease | tostring)] | @tsv',
    `repos/${repository}/releases?per_page=100`,
  ])
  if (!output) return []
  return output.split('\n').map((line) => {
    const [tag_name, draft, prerelease] = line.split('\t')
    if (
      !tag_name ||
      !['true', 'false'].includes(draft) ||
      !['true', 'false'].includes(prerelease)
    ) {
      throw new Error(`Invalid GitHub release history row: ${line}`)
    }
    return { tag_name, draft: draft === 'true', prerelease: prerelease === 'true' }
  })
}

function readPreparedVersion(root) {
  const markerPath = path.join(root, 'release-version.json')
  if (!fs.existsSync(markerPath)) return null
  const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'))
  if (!marker || typeof marker.version !== 'string') {
    throw new Error('release-version.json has no version')
  }
  const parsed = parseVersion(marker.version)
  if (!parsed) throw new Error(`Invalid prepared release version: ${marker.version}`)
  if (marker.release_type !== (parsed.sequence === null ? 'stable' : 'datarose')) {
    throw new Error(`Prepared release type does not match ${marker.version}`)
  }
  return marker
}

function rejectIfExists(command, args, description) {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.status === 0) throw new Error(`${description} already exists`)
  if (result.status !== 0 && result.status !== 1 && result.status !== 2) {
    throw new Error(result.stderr || `Could not check ${description}`)
  }
}

async function prepare({ root = path.resolve(__dirname, '../../..'), env = process.env } = {}) {
  const packages = readPublicPackages(root)
  const extension = packages.find(({ pkg }) => pkg.name === 'vscode-tailwindcss')
  if (!extension) throw new Error('Public VS Code extension manifest not found')
  if (packages.length === 0) throw new Error('No public package manifests found')
  for (const { pkg } of packages) {
    if (!parseVersion(pkg.version))
      throw new Error(`Invalid package version: ${pkg.name}@${pkg.version}`)
    if (pkg.version !== extension.pkg.version) {
      throw new Error(`Public workspace versions are not synchronized: ${pkg.name}@${pkg.version}`)
    }
  }

  const repository = env.GITHUB_REPOSITORY
  if (!repository) throw new Error('GITHUB_REPOSITORY is required')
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
  const next = resolveNextVersion({
    baseBump: env.BASE_BUMP || 'none',
    releaseType: env.RELEASE_TYPE || 'datarose',
    releases: readForkReleaseHistory(repository),
    currentVersion: extension.pkg.version,
    preparedVersion: readPreparedVersion(root)?.version,
  })
  const { version } = next
  const branch = `release/v${version}`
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
    `${JSON.stringify({ version, release_type: next.prerelease ? 'datarose' : 'stable' }, null, 2)}\n`,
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
  readForkReleaseHistory,
  readPreparedVersion,
  prepare,
  readPublicPackages,
}
