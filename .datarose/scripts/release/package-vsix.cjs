const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const { parseVersion } = require('./version.cjs')

const root = path.resolve(__dirname, '../../..')
const extensionPath = path.join(root, 'packages/vscode-tailwindcss')
const manifestPath = path.join(extensionPath, 'package.json')
const releaseMarkerPath = path.join(root, 'release-version.json')

function publicPackages() {
  return fs
    .readdirSync(path.join(root, 'packages'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(root, 'packages', entry.name, 'package.json'))
    .filter((file) => fs.existsSync(file))
    .map((file) => JSON.parse(fs.readFileSync(file, 'utf8')))
    .filter((pkg) => !pkg.private)
}

function zipEntry(vsix, name) {
  return execFileSync('unzip', ['-p', vsix, name], { encoding: 'utf8' })
}

function verifyIdentity(extension, version) {
  if (
    extension.publisher !== 'datarose-dev' ||
    extension.name !== 'vscode-tailwindcss' ||
    extension.version !== version
  ) {
    throw new Error(
      `VSIX identity mismatch: ${extension.publisher}.${extension.name}@${extension.version}`,
    )
  }
}

function verifyFiles(entries, extension) {
  const requiredFiles = [
    'extension/package.json',
    'extension/README.md',
    'extension/LICENSE.txt',
    'extension/UPSTREAM-LICENSE',
    'extension/dist/ThirdPartyNotices.txt',
    `extension/${extension.main}`,
    'extension/dist/tailwindServer.js',
    'extension/dist/tailwindModeServer.js',
    'extension/dist/oxide-helper.js',
  ]
  for (const file of requiredFiles) {
    if (!entries.has(file)) throw new Error(`VSIX is missing ${file}`)
  }
}

function verifyArchive(vsix, version) {
  const entries = new Set(
    execFileSync('unzip', ['-Z1', vsix], { encoding: 'utf8' }).split('\n').filter(Boolean),
  )
  const extension = JSON.parse(zipEntry(vsix, 'extension/package.json'))
  verifyIdentity(extension, version)
  verifyFiles(entries, extension)
  return { entries, extension }
}

function vscePackageArgs(version) {
  const parsedVersion = parseVersion(version)
  if (!parsedVersion) throw new Error(`Invalid VSIX package version: ${version}`)
  return [
    'exec',
    'vsce',
    'package',
    '--no-dependencies',
    ...(parsedVersion.sequence === null ? [] : ['--pre-release']),
  ]
}

function packageVsix({ env = process.env } = {}) {
  const marker = JSON.parse(fs.readFileSync(releaseMarkerPath, 'utf8'))
  const version = marker.version
  const parsedVersion = parseVersion(version)
  if (!parsedVersion) throw new Error('release-version.json has an invalid version')
  const releaseType = parsedVersion.sequence === null ? 'stable' : 'datarose'
  if (marker.release_type !== releaseType) {
    throw new Error(`release-version.json release type does not match ${version}`)
  }
  if (env.RELEASE_VERSION && env.RELEASE_VERSION !== version) {
    throw new Error(
      `Requested version ${env.RELEASE_VERSION} does not match prepared version ${version}`,
    )
  }
  const packages = publicPackages()
  const extensionManifest = packages.find((pkg) => pkg.name === 'vscode-tailwindcss')
  if (!extensionManifest) {
    throw new Error('Public VS Code extension manifest not found')
  }
  for (const pkg of packages) {
    if (pkg.version !== version)
      throw new Error(`${pkg.name} version ${pkg.version} does not match ${version}`)
  }
  const result = spawnSync('pnpm', vscePackageArgs(version), {
    cwd: extensionPath,
    encoding: 'utf8',
    stdio: 'inherit',
  })
  if (result.status !== 0) throw new Error('VSIX packaging failed')
  const vsixes = fs.readdirSync(extensionPath).filter((file) => file.endsWith('.vsix'))
  if (vsixes.length !== 1) throw new Error(`Expected one VSIX package; found ${vsixes.length}`)
  const vsix = path.join(extensionPath, vsixes[0])
  verifyArchive(vsix, version)

  const data = fs.readFileSync(vsix)
  const output = path.join(root, 'release-assets')
  fs.mkdirSync(output, { recursive: true })
  fs.copyFileSync(vsix, path.join(output, path.basename(vsix)))
  const artifact = {
    version,
    prerelease: parsedVersion.sequence !== null,
    source_sha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    name: path.basename(vsix),
    size: data.length,
    digest: `sha256:${crypto.createHash('sha256').update(data).digest('hex')}`,
  }
  fs.writeFileSync(
    path.join(output, 'release-manifest.json'),
    `${JSON.stringify(artifact, null, 2)}\n`,
  )
  if (env.GITHUB_OUTPUT) {
    fs.appendFileSync(env.GITHUB_OUTPUT, `version=${version}\n`)
  }
  return artifact
}

if (require.main === module) {
  try {
    packageVsix()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

module.exports = {
  packageVsix,
  publicPackages,
  verifyArchive,
  verifyFiles,
  verifyIdentity,
  vscePackageArgs,
}
