const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { parseVersion } = require('./version.cjs')

const marker = '<!-- datarose:intellisense-production-release:v1 -->'

function expectedAssets(directory, env, context) {
  const artifactId = Number(env.ARTIFACT_ID)
  if (!Number.isSafeInteger(artifactId) || artifactId < 1) {
    throw new Error('No valid transport artifact id; artifact retained.')
  }
  if (env.ARTIFACT_DOWNLOAD_RESULT !== 'success') {
    throw new Error(`Artifact ${artifactId} download failed; artifact retained.`)
  }
  const manifestPath = path.join(directory, 'release-manifest.json')
  if (!fs.existsSync(manifestPath))
    throw new Error(`Artifact ${artifactId} has no release manifest.`)
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const parsedVersion = parseVersion(env.RELEASE_VERSION)
  if (
    !parsedVersion ||
    manifest.version !== env.RELEASE_VERSION ||
    manifest.prerelease !== (parsedVersion.sequence !== null) ||
    manifest.source_sha !== context.sha
  ) {
    throw new Error('Transport artifact version or source SHA does not match this workflow.')
  }
  const files = fs
    .readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.vsix'))
  if (files.length !== 1) throw new Error(`Expected one VSIX in artifact; found ${files.length}.`)
  const file = path.join(directory, files[0].name)
  const data = fs.readFileSync(file)
  const digest = `sha256:${crypto.createHash('sha256').update(data).digest('hex')}`
  if (
    manifest.name !== files[0].name ||
    manifest.size !== data.length ||
    manifest.digest !== digest
  ) {
    throw new Error('Transport VSIX does not match its verified manifest.')
  }
  return {
    artifactId,
    assets: [{ file, name: files[0].name, size: data.length, digest }],
  }
}

module.exports = async function productionRelease({ github, context, core, env = process.env }) {
  const version = env.RELEASE_VERSION || ''
  const parsedVersion = parseVersion(version)
  if (!parsedVersion) {
    core.setFailed(`Invalid prepared release version ${version || '(empty)'}; artifact retained.`)
    return
  }

  let artifactId
  try {
    const prepared = expectedAssets('release-assets', env, context)
    artifactId = prepared.artifactId
    const { assets } = prepared
    const prerelease = parsedVersion.sequence !== null
    const tag = `v${version}`
    const releases = await github.paginate(github.rest.repos.listReleases, {
      ...context.repo,
      per_page: 100,
    })
    const matches = releases.filter((release) => release.tag_name === tag)
    if (matches.length > 1) throw new Error(`Multiple releases use tag ${tag}.`)
    let release = matches[0] || null

    const readTag = async () => {
      try {
        const ref = await github.rest.git.getRef({ ...context.repo, ref: `tags/${tag}` })
        if (ref.data.object.type !== 'commit' || ref.data.object.sha !== context.sha) {
          throw new Error(`Tag ${tag} does not point at source commit ${context.sha}.`)
        }
        return true
      } catch (error) {
        if (error.status === 404) return false
        throw error
      }
    }

    const tagExists = await readTag()
    const body = [
      marker,
      `Version: ${version}`,
      `Source commit: ${context.sha}`,
      `Workflow run: ${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`,
      `VSIX: ${assets[0].name}`,
    ].join('\n')
    if (!release) {
      if (tagExists)
        throw new Error(`Tag ${tag} exists without an owned release; refusing overwrite.`)
      release = (
        await github.rest.repos.createRelease({
          ...context.repo,
          tag_name: tag,
          target_commitish: context.sha,
          name: tag,
          body,
          draft: true,
          prerelease,
          make_latest: 'false',
        })
      ).data
    } else if (
      !(release.body || '').includes(marker) ||
      release.target_commitish !== context.sha ||
      release.prerelease !== prerelease ||
      !(release.body || '').includes(`Version: ${version}`) ||
      !(release.body || '').includes(`Source commit: ${context.sha}`)
    ) {
      throw new Error(`Release ${tag} is not an owned release for this version and SHA.`)
    }
    if (!release.draft && !tagExists) {
      throw new Error(`Published release ${tag} has no tag pointing at source SHA.`)
    }

    const listAssets = async () =>
      github.paginate(github.rest.repos.listReleaseAssets, {
        ...context.repo,
        release_id: release.id,
        per_page: 100,
      })
    const verifyAssets = async (allowMissing) => {
      const expected = new Map(assets.map((asset) => [asset.name, asset]))
      const found = new Set()
      for (const actual of await listAssets()) {
        const expectedAsset = expected.get(actual.name)
        if (!expectedAsset) throw new Error(`Release has unrelated asset ${actual.name}.`)
        if (found.has(actual.name)) throw new Error(`Release has duplicate asset ${actual.name}.`)
        found.add(actual.name)
        if (actual.size !== expectedAsset.size || actual.digest !== expectedAsset.digest) {
          throw new Error(`${actual.name} size or SHA-256 digest mismatch.`)
        }
      }
      const missing = assets.filter((asset) => !found.has(asset.name))
      if (!allowMissing && missing.length) {
        throw new Error(
          `Release is missing asset ${missing.map((asset) => asset.name).join(', ')}.`,
        )
      }
      return missing
    }

    for (const asset of await verifyAssets(release.draft)) {
      await github.rest.repos.uploadReleaseAsset({
        ...context.repo,
        release_id: release.id,
        name: asset.name,
        data: fs.readFileSync(asset.file),
        headers: {
          'content-type': 'application/zip',
          'content-length': asset.size,
        },
      })
    }
    await verifyAssets(false)

    if (release.draft) {
      await readTag()
      release = (
        await github.rest.repos.updateRelease({
          ...context.repo,
          release_id: release.id,
          draft: false,
          prerelease,
          make_latest: prerelease ? 'false' : 'true',
        })
      ).data
    }
    const published = (
      await github.rest.repos.getRelease({ ...context.repo, release_id: release.id })
    ).data
    if (
      published.draft !== false ||
      published.tag_name !== tag ||
      published.target_commitish !== context.sha ||
      published.prerelease !== prerelease ||
      !(published.body || '').includes(marker) ||
      !(published.body || '').includes(`Version: ${version}`) ||
      !(published.body || '').includes(`Source commit: ${context.sha}`)
    ) {
      throw new Error('Published release metadata verification failed.')
    }
    if (!(await readTag())) throw new Error(`Published tag ${tag} is missing.`)
    await verifyAssets(false)
    await github.rest.actions.deleteArtifact({ ...context.repo, artifact_id: artifactId })
  } catch (error) {
    core.setFailed(
      `Release publication failed${artifactId ? `; artifact ${artifactId} retained` : '; artifact retained'}. ${error.message}`,
    )
  }
}

module.exports.expectedAssets = expectedAssets
module.exports.marker = marker
