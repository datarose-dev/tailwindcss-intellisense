const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const production = require('./production-release.cjs')
const preview = require('./preview-release.cjs')
const cleanup = require('./cleanup-test-releases.cjs')
const prepare = require('./prepare-release.cjs')
const packageVsix = require('./package-vsix.cjs')

const sha = 'a'.repeat(40)
const version = '1.2.3'
const context = {
  repo: { owner: 'datarose-dev', repo: 'tailwindcss-intellisense' },
  serverUrl: 'https://github.com',
  runId: 123,
  sha,
}

function coreMock() {
  return {
    failures: [],
    summary: {
      addHeading() {
        return this
      },
      addList() {
        return this
      },
      addLink() {
        return this
      },
      async write() {},
    },
    setFailed(message) {
      this.failures.push(message)
    },
  }
}

function fakeGitHub({
  release = null,
  tag = false,
  tagSha = sha,
  tagType = 'commit',
  assets = [],
  foreignTagOnUpload = false,
} = {}) {
  const state = {
    release,
    tag,
    assets,
    uploaded: 0,
    deletedArtifacts: [],
    releaseDeletes: [],
    tagDeletes: [],
    releaseCreates: [],
    updates: [],
    tagAtDraftCreation: null,
  }
  const github = {
    rest: {
      repos: {
        async listReleases() {
          return { data: state.release ? [state.release] : [] }
        },
        async createRelease(input) {
          state.releaseCreates.push(input)
          state.tagAtDraftCreation = state.tag
          state.release = {
            id: 33,
            html_url:
              'https://github.com/datarose-dev/tailwindcss-intellisense/releases/tag/v1.2.3',
            draft: input.draft,
            tag_name: input.tag_name,
            target_commitish: input.target_commitish,
            prerelease: input.prerelease,
            body: input.body,
            name: input.name,
          }
          return { data: state.release }
        },
        async listReleaseAssets() {
          return { data: state.assets }
        },
        async uploadReleaseAsset(input) {
          state.uploaded++
          if (foreignTagOnUpload) state.tag = true
          const bytes = Buffer.from(input.data)
          state.assets.push({
            name: input.name,
            size: bytes.length,
            digest: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`,
          })
          return { data: state.assets.at(-1) }
        },
        async updateRelease(input) {
          state.updates.push(input)
          state.release.draft = input.draft
          state.release.prerelease = input.prerelease
          if (!input.draft) state.tag = true
          return { data: state.release }
        },
        async getRelease() {
          return { data: state.release }
        },
        async deleteRelease(input) {
          state.releaseDeletes.push(input.release_id)
        },
      },
      git: {
        async getRef() {
          if (!state.tag) {
            const error = new Error('not found')
            error.status = 404
            throw error
          }
          return { data: { object: { type: tagType, sha: tagSha } } }
        },
        async deleteRef(input) {
          state.tagDeletes.push(input.ref)
        },
      },
      actions: {
        async deleteArtifact(input) {
          state.deletedArtifacts.push(input.artifact_id)
        },
      },
    },
    async paginate(method, input) {
      const { data } = await method(input)
      return data
    },
  }
  return { github, state }
}

async function withArtifact(run) {
  const previous = process.cwd()
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'intellisense-release-'))
  process.chdir(temp)
  try {
    const directory = path.join(temp, 'release-assets')
    fs.mkdirSync(directory)
    const bytes = Buffer.from('fake vsix bytes')
    const name = 'vscode-tailwindcss-1.2.3.vsix'
    fs.writeFileSync(path.join(directory, name), bytes)
    fs.writeFileSync(
      path.join(directory, 'release-manifest.json'),
      JSON.stringify({
        version,
        source_sha: sha,
        name,
        size: bytes.length,
        digest: `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`,
      }),
    )
    await run({ directory, name, bytes })
  } finally {
    process.chdir(previous)
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

const env = () => ({
  RELEASE_VERSION: version,
  ARTIFACT_ID: '987',
  ARTIFACT_DOWNLOAD_RESULT: 'success',
})

test('stable version selection supports patch, minor, major, and rejects unsafe values', () => {
  assert.equal(prepare.nextVersion('0.16.0', 'patch'), '0.16.1')
  assert.equal(prepare.nextVersion('0.16.0', 'minor'), '0.17.0')
  assert.equal(prepare.nextVersion('0.16.0', 'major'), '1.0.0')
  assert.equal(prepare.compareVersions('1.10.0', '1.9.9'), 1)
  assert.equal(prepare.selectVersion('0.16.0', 'patch', '0.20.0'), '0.20.0')
  assert.throws(() => prepare.selectVersion('0.16.0', 'patch', '0.16.0'), /must be greater/)
  assert.throws(() => prepare.parseVersion('1.2.3-beta.1'), /Invalid stable version/)
})

test('real package tree has synchronized public manifests and ignores the private workspace', () => {
  const packages = prepare.readPublicPackages(path.resolve(__dirname, '../..'))
  assert.equal(packages.filter(({ pkg }) => pkg.name === 'vscode-tailwindcss').length, 1)
  assert.ok(packages.length >= 2)
  assert.equal(
    packages.every(({ pkg }) => !pkg.private),
    true,
  )
  assert.equal(new Set(packages.map(({ pkg }) => pkg.version)).size, 1)
})

test('VSIX verification rejects wrong publisher, name, version, and missing packaged files', () => {
  const manifest = {
    publisher: 'datarose-dev',
    name: 'vscode-tailwindcss',
    version,
    main: 'dist/extension.js',
  }
  assert.doesNotThrow(() => packageVsix.verifyIdentity(manifest, version))
  assert.throws(
    () => packageVsix.verifyIdentity({ ...manifest, publisher: 'wrong' }, version),
    /identity mismatch/,
  )
  assert.throws(
    () => packageVsix.verifyIdentity({ ...manifest, name: 'wrong' }, version),
    /identity mismatch/,
  )
  assert.throws(
    () => packageVsix.verifyIdentity({ ...manifest, version: '0.0.0' }, version),
    /identity mismatch/,
  )
  const files = new Set([
    'extension/package.json',
    'extension/README.md',
    'extension/LICENSE.txt',
    'extension/UPSTREAM-LICENSE',
    'extension/dist/ThirdPartyNotices.txt',
    'extension/dist/extension.js',
    'extension/dist/tailwindServer.js',
    'extension/dist/tailwindModeServer.js',
    'extension/dist/oxide-helper.js',
  ])
  assert.doesNotThrow(() => packageVsix.verifyFiles(files, manifest))
  files.delete('extension/dist/ThirdPartyNotices.txt')
  assert.throws(() => packageVsix.verifyFiles(files, manifest), /ThirdPartyNotices/)
})

test(
  'provided VSIX archive matches the real package layout',
  { skip: !process.env.INTELLISENSE_VSIX_FIXTURE },
  () => {
    packageVsix.verifyArchive(process.env.INTELLISENSE_VSIX_FIXTURE, '0.16.0')
  },
)

test('production creates, verifies, publishes, then deletes only the exact transport artifact', async () => {
  await withArtifact(async () => {
    const { github, state } = fakeGitHub()
    const core = coreMock()
    await production({ github, context, core, env: env() })
    assert.deepEqual(core.failures, [])
    assert.equal(state.releaseCreates[0].draft, true)
    assert.equal(state.tagAtDraftCreation, false)
    assert.equal(state.releaseCreates[0].tag_name, 'v1.2.3')
    assert.equal(state.uploaded, 1)
    assert.equal(state.updates.length, 1)
    assert.deepEqual(state.deletedArtifacts, [987])
  })
})

test('production resumes a matching owned draft without replacing its matching asset', async () => {
  await withArtifact(async ({ name, bytes }) => {
    const digest = `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`
    const release = {
      id: 8,
      draft: true,
      tag_name: 'v1.2.3',
      target_commitish: sha,
      prerelease: false,
      body: `${production.marker}\nVersion: ${version}\nSource commit: ${sha}`,
    }
    const { github, state } = fakeGitHub({
      release,
      assets: [{ name, size: bytes.length, digest }],
    })
    const core = coreMock()
    await production({ github, context, core, env: env() })
    assert.deepEqual(core.failures, [])
    assert.equal(state.uploaded, 0)
    assert.deepEqual(state.deletedArtifacts, [987])
  })
})

test('production refuses mismatched ownership and retains the transport artifact', async () => {
  await withArtifact(async () => {
    const release = {
      id: 8,
      draft: true,
      tag_name: 'v1.2.3',
      target_commitish: 'b'.repeat(40),
      prerelease: false,
      body: 'not owned',
    }
    const { github, state } = fakeGitHub({ release, tag: true })
    const core = coreMock()
    await production({ github, context, core, env: env() })
    assert.equal(core.failures.length, 1)
    assert.deepEqual(state.deletedArtifacts, [])
  })
})

test('production rejects a same-name asset with wrong digest and keeps artifact', async () => {
  await withArtifact(async ({ name, bytes }) => {
    const release = {
      id: 8,
      draft: true,
      tag_name: 'v1.2.3',
      target_commitish: sha,
      prerelease: false,
      body: `${production.marker}\nVersion: ${version}\nSource commit: ${sha}`,
    }
    const { github, state } = fakeGitHub({
      release,
      tag: true,
      assets: [{ name, size: bytes.length, digest: 'sha256:wrong' }],
    })
    const core = coreMock()
    await production({ github, context, core, env: env() })
    assert.equal(core.failures.length, 1)
    assert.deepEqual(state.deletedArtifacts, [])
  })
})

test('production rejects an invalid or unavailable artifact before API writes', async () => {
  await withArtifact(async () => {
    const { github, state } = fakeGitHub()
    const core = coreMock()
    await production({
      github,
      context,
      core,
      env: { ...env(), ARTIFACT_ID: '', ARTIFACT_DOWNLOAD_RESULT: 'failure' },
    })
    assert.equal(core.failures.length, 1)
    assert.equal(state.releaseCreates.length, 0)
    assert.deepEqual(state.deletedArtifacts, [])
  })
})

test('production refuses an orphan tag even when its SHA matches', async () => {
  await withArtifact(async () => {
    const { github, state } = fakeGitHub({ tag: true })
    const core = coreMock()
    await production({ github, context, core, env: env() })
    assert.equal(core.failures.length, 1)
    assert.match(core.failures[0], /exists without an owned release/)
    assert.equal(state.releaseCreates.length, 0)
    assert.deepEqual(state.deletedArtifacts, [])
  })
})

test('production rejects foreign or mismatched tags', async () => {
  await withArtifact(async () => {
    const { github, state } = fakeGitHub({ tag: true, tagSha: 'b'.repeat(40) })
    const core = coreMock()
    await production({ github, context, core, env: env() })
    assert.equal(core.failures.length, 1)
    assert.match(core.failures[0], /does not point at source commit/)
    assert.equal(state.releaseCreates.length, 0)
    assert.deepEqual(state.deletedArtifacts, [])
  })
})

test('production rechecks tag ownership immediately before publishing a draft', async () => {
  await withArtifact(async () => {
    const { github, state } = fakeGitHub({
      foreignTagOnUpload: true,
      tagSha: 'b'.repeat(40),
    })
    const core = coreMock()
    await production({ github, context, core, env: env() })
    assert.equal(core.failures.length, 1)
    assert.match(core.failures[0], /does not point at source commit/)
    assert.equal(state.updates.length, 0)
    assert.deepEqual(state.deletedArtifacts, [])
  })
})

test('preview creates an isolated draft and removes exact artifact only after digest verification', async () => {
  await withArtifact(async ({ name }) => {
    fs.mkdirSync('preview-assets')
    fs.copyFileSync(path.join('release-assets', name), path.join('preview-assets', name))
    fs.copyFileSync(
      path.join('release-assets', 'release-manifest.json'),
      path.join('preview-assets', 'release-manifest.json'),
    )
    const { github, state } = fakeGitHub()
    const core = coreMock()
    await preview({
      github,
      context,
      core,
      env: { ...env(), RUN_ATTEMPT: '2', BUILD_RESULT: 'success' },
    })
    assert.deepEqual(core.failures, [])
    assert.equal(state.releaseCreates[0].tag_name, 'test-release-123-2')
    assert.equal(state.releaseCreates[0].draft, true)
    assert.equal(state.tagAtDraftCreation, false)
    assert.equal(state.tag, false)
    assert.equal(state.uploaded, 1)
    assert.deepEqual(state.deletedArtifacts, [987])
  })
})

test('preview rejects a foreign tag and does not create an unowned draft', async () => {
  await withArtifact(async ({ name }) => {
    fs.mkdirSync('preview-assets')
    fs.copyFileSync(path.join('release-assets', name), path.join('preview-assets', name))
    fs.copyFileSync(
      path.join('release-assets', 'release-manifest.json'),
      path.join('preview-assets', 'release-manifest.json'),
    )
    const { github, state } = fakeGitHub({ tag: true, tagSha: 'b'.repeat(40) })
    const core = coreMock()
    await preview({
      github,
      context,
      core,
      env: { ...env(), RUN_ATTEMPT: '3', BUILD_RESULT: 'success' },
    })
    assert.equal(core.failures.length, 1)
    assert.match(core.failures[0], /different source commit/)
    assert.equal(state.releaseCreates.length, 0)
    assert.deepEqual(state.deletedArtifacts, [])
  })
})

test('preview keeps failed or missing transport artifacts', async () => {
  await withArtifact(async () => {
    const { github, state } = fakeGitHub()
    const core = coreMock()
    await preview({
      github,
      context,
      core,
      env: {
        ...env(),
        RUN_ATTEMPT: '1',
        BUILD_RESULT: 'failure',
        ARTIFACT_DOWNLOAD_RESULT: 'failure',
      },
    })
    assert.equal(state.releaseCreates[0].tag_name, 'test-release-123-1')
    assert.ok(core.failures.length > 0)
    assert.deepEqual(state.deletedArtifacts, [])
  })
})

test('cleanup defaults to dry run and deletes only owned drafts and direct matching tags', async () => {
  const owned = {
    id: 14,
    name: 'Test',
    draft: true,
    tag_name: 'test-release-10-1',
    target_commitish: sha,
    body: cleanup.marker,
  }
  const unowned = {
    id: 15,
    name: 'Other',
    draft: true,
    tag_name: 'test-release-11-1',
    target_commitish: sha,
    body: 'not owned',
  }
  const { github, state } = fakeGitHub({ release: owned, tag: true })
  state.release = owned
  const originalPaginate = github.paginate
  github.paginate = async (method, input) => {
    if (method === github.rest.repos.listReleases) return [owned, unowned]
    return originalPaginate(method, input)
  }
  const core = coreMock()
  await cleanup({ github, context, core })
  assert.deepEqual(state.releaseDeletes, [])
  await cleanup({ github, context, core, env: { DRY_RUN: 'false' } })
  assert.deepEqual(state.releaseDeletes, [14])
  assert.deepEqual(state.tagDeletes, ['tags/test-release-10-1'])
})
