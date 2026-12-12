const fs = require('node:fs')
const production = require('./production-release.cjs')

const marker = '<!-- datarose:intellisense-test-release:v1 -->'

module.exports = async function previewRelease({ github, context, core, env = process.env }) {
  const attempt = env.RUN_ATTEMPT
  const tag = `test-release-${context.runId}-${attempt}`
  const artifactId = Number(env.ARTIFACT_ID)
  const hasArtifact = Number.isSafeInteger(artifactId) && artifactId > 0
  const downloaded = !hasArtifact || env.ARTIFACT_DOWNLOAD_RESULT === 'success'
  let assets = []
  let artifactManifest = null
  let artifactError = null
  if (hasArtifact && downloaded) {
    try {
      const prepared = production.expectedAssets('preview-assets', env, context)
      assets = prepared.assets
      artifactManifest = prepared
    } catch (error) {
      artifactError = error
    }
  }
  const runUrl = `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`
  const body = [
    marker,
    'Test draft only. This release must never be published.',
    `Build conclusion: ${env.BUILD_RESULT || 'unknown'}`,
    `Workflow run: ${runUrl}`,
    `Source commit: ${context.sha}`,
    `Version: ${env.RELEASE_VERSION || 'unavailable'}`,
    `Archive transfer: ${hasArtifact ? (downloaded ? 'downloaded' : 'failed; artifact retained') : 'no artifact created'}`,
    assets.length ? `VSIX: ${assets[0].name}` : 'No verified VSIX attached.',
  ].join('\n')
  let release
  try {
    const releases = await github.paginate(github.rest.repos.listReleases, {
      ...context.repo,
      per_page: 100,
    })
    if (releases.some((item) => item.tag_name === tag)) {
      throw new Error(`Preview tag ${tag} already has a release; refusing overwrite.`)
    }
    const tagRef = `tags/${tag}`
    try {
      const ref = await github.rest.git.getRef({ ...context.repo, ref: tagRef })
      if (ref.data.object.type !== 'commit' || ref.data.object.sha !== context.sha) {
        throw new Error(`Preview tag ${tag} points to a different source commit.`)
      }
      throw new Error(`Preview tag ${tag} exists without an owned release; refusing overwrite.`)
    } catch (error) {
      if (error.status !== 404) throw error
    }
    release = (
      await github.rest.repos.createRelease({
        ...context.repo,
        tag_name: tag,
        target_commitish: context.sha,
        name: `Test draft ${context.runId}.${attempt}`,
        body,
        draft: true,
        prerelease: true,
        make_latest: 'false',
      })
    ).data
    for (const asset of assets) {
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
    const current = (
      await github.rest.repos.getRelease({ ...context.repo, release_id: release.id })
    ).data
    let ref = null
    try {
      ref = await github.rest.git.getRef({ ...context.repo, ref: tagRef })
      if (ref.data.object.type !== 'commit' || ref.data.object.sha !== context.sha) {
        throw new Error(`Preview tag ${tag} points to a different source commit.`)
      }
    } catch (error) {
      if (error.status !== 404) throw error
    }
    if (
      current.draft !== true ||
      current.tag_name !== tag ||
      current.target_commitish !== context.sha ||
      current.prerelease !== true ||
      !(current.body || '').includes(marker) ||
      !(current.body || '').includes(`Source commit: ${context.sha}`) ||
      (ref && (ref.data.object.type !== 'commit' || ref.data.object.sha !== context.sha))
    ) {
      throw new Error('Preview draft or tag verification failed.')
    }
    const listed = await github.paginate(github.rest.repos.listReleaseAssets, {
      ...context.repo,
      release_id: release.id,
      per_page: 100,
    })
    if (
      listed.length !== assets.length ||
      assets.some(
        (expected) =>
          !listed.some(
            (actual) =>
              actual.name === expected.name &&
              actual.size === expected.size &&
              actual.digest === expected.digest,
          ),
      )
    ) {
      throw new Error('Preview asset size or SHA-256 digest verification failed.')
    }
    if (artifactManifest) {
      await github.rest.actions.deleteArtifact({
        ...context.repo,
        artifact_id: artifactManifest.artifactId,
      })
    }
    core.summary
      .addHeading(`Test draft: ${current.html_url || tag}`)
      .addList([
        `Build: ${env.BUILD_RESULT || 'unknown'}`,
        `Version: ${env.RELEASE_VERSION || 'unavailable'}`,
        `VSIX: ${assets.length ? assets[0].name : 'none'}`,
        `Transport artifact: ${artifactManifest ? 'deleted after digest verification' : 'retained'}`,
      ])
    await core.summary.write()
    if (env.BUILD_RESULT !== 'success')
      core.setFailed(`Test draft created; build result was ${env.BUILD_RESULT}.`)
    if (env.BUILD_RESULT === 'success' && !hasArtifact) {
      core.setFailed('Test draft created; successful build has no transport artifact.')
    }
    if (artifactError)
      core.setFailed(`Test draft created; artifact retained. ${artifactError.message}`)
    if (hasArtifact && !downloaded)
      core.setFailed(`Test draft created; artifact ${artifactId} download failed and was retained.`)
    if (hasArtifact && downloaded && !assets.length) {
      core.setFailed(
        `Test draft created; artifact ${artifactId} had no verified VSIX and was retained.`,
      )
    }
  } catch (error) {
    if (release) {
      core.setFailed(
        `Test draft created; artifact retained because verification failed. ${error.message}`,
      )
    } else {
      core.setFailed(`Test draft creation failed; artifact retained. ${error.message}`)
    }
  }
}

module.exports.marker = marker
