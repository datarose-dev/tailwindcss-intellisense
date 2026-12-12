module.exports = async function cleanupTestReleases({ github, context, core, env = process.env }) {
  const marker = '<!-- datarose:intellisense-test-release:v1 -->'
  const tagPattern = /^test-release-[0-9]+-[0-9]+$/
  const releases = await github.paginate(github.rest.repos.listReleases, {
    ...context.repo,
    per_page: 100,
  })
  const candidates = releases.filter(
    (release) =>
      release.draft === true &&
      tagPattern.test(release.tag_name) &&
      (release.body || '').includes(marker),
  )
  const dryRun = env.DRY_RUN !== 'false'
  const results = []
  for (const candidate of candidates) {
    if (dryRun) {
      results.push(`Would delete: ${candidate.name} (${candidate.tag_name})`)
      continue
    }
    const current = (
      await github.rest.repos.getRelease({
        ...context.repo,
        release_id: candidate.id,
      })
    ).data
    if (
      current.draft !== true ||
      current.tag_name !== candidate.tag_name ||
      !tagPattern.test(current.tag_name) ||
      !(current.body || '').includes(marker)
    ) {
      results.push(`Preserved after recheck: ${candidate.name} (${candidate.tag_name})`)
      continue
    }
    let tagSha = null
    let tagResult = 'tag absent'
    try {
      const ref = await github.rest.git.getRef({
        ...context.repo,
        ref: `tags/${current.tag_name}`,
      })
      if (ref.data.object.type === 'commit' && ref.data.object.sha === current.target_commitish) {
        tagSha = ref.data.object.sha
      } else {
        tagResult = 'tag preserved (target mismatch or non-commit)'
      }
    } catch (error) {
      if (error.status !== 404) throw error
    }
    await github.rest.repos.deleteRelease({
      ...context.repo,
      release_id: current.id,
    })
    if (tagSha) {
      try {
        await github.rest.git.deleteRef({
          ...context.repo,
          ref: `tags/${current.tag_name}`,
        })
        tagResult = 'owned tag deleted'
      } catch (error) {
        if (error.status !== 404) throw error
        tagResult = 'tag disappeared before deletion'
      }
    }
    results.push(`Deleted: ${current.name} (${current.tag_name}); ${tagResult}`)
  }
  core.summary
    .addHeading(dryRun ? 'Test draft cleanup (dry run)' : 'Test draft cleanup')
    .addList(results.length ? results : ['No matching test drafts'])
  await core.summary.write()
}

module.exports.marker = '<!-- datarose:intellisense-test-release:v1 -->'
