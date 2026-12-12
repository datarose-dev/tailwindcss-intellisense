const upstream = { owner: 'tailwindlabs', repo: 'tailwindcss-intellisense' }
const baseline = 'v0.16.0'
const baselineDate = Date.parse('2026-07-17T15:26:37Z')
const marker = (tag) => `<!-- datarose:upstream-release:${tag} -->`

module.exports = async ({ github, context }) => {
  const releases = await github.paginate(github.rest.repos.listReleases, {
    ...upstream,
    per_page: 100,
  })
  const issues = await github.paginate(github.rest.issues.listForRepo, {
    ...context.repo,
    state: 'all',
    per_page: 100,
  })
  const known = new Set(
    issues
      .filter((issue) => !issue.pull_request && issue.body)
      .map((issue) => issue.body.split('\n', 1)[0]),
  )

  const stable = releases
    .filter(
      (release) =>
        !release.draft &&
        !release.prerelease &&
        /^v\d+\.\d+\.\d+$/.test(release.tag_name) &&
        release.tag_name !== baseline &&
        Date.parse(release.published_at) > baselineDate,
    )
    .sort((a, b) => Date.parse(a.published_at) - Date.parse(b.published_at))

  let previousTag = baseline
  for (const release of stable) {
    const releaseMarker = marker(release.tag_name)
    if (!known.has(releaseMarker)) {
      const notes = (release.body || '_No release notes provided._').slice(0, 12000)
      const suffix = (release.body || '').length > 12000 ? '\n\n_(Release notes truncated.)_' : ''
      const body = [
        releaseMarker,
        `Upstream release: **${release.tag_name}**`,
        '',
        `- [Release](${release.html_url})`,
        `- [Changelog](https://github.com/tailwindlabs/tailwindcss-intellisense/blob/${release.tag_name}/packages/vscode-tailwindcss/CHANGELOG.md)`,
        `- [Changes since ${previousTag}](https://github.com/${upstream.owner}/${upstream.repo}/compare/${previousTag}...${release.tag_name})`,
        '',
        '### Upstream release notes',
        '',
        notes + suffix,
        '',
        '### Datarose release checklist',
        '',
        '- [ ] Sync upstream changes.',
        '- [ ] Run tests.',
        '- [ ] Prepare and verify the VSIX before publishing on GitHub.',
        '',
        'In the publishing PR description, include `Closes #<this issue number>`.',
      ].join('\n')
      await github.rest.issues.create({
        ...context.repo,
        title: `Upstream Tailwind CSS IntelliSense ${release.tag_name} released`,
        body,
      })
      known.add(releaseMarker)
    }
    previousTag = release.tag_name
  }
}
