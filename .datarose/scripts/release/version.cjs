const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-datarose\.([1-9]\d*))?$/

function parseVersion(version) {
  const match = versionPattern.exec(version || '')
  if (!match) return null
  const [major, minor, patch, sequence] = match
    .slice(1)
    .map((part) => (part === undefined ? null : Number(part)))
  if (
    [major, minor, patch, sequence].some((part) => part !== null && !Number.isSafeInteger(part))
  ) {
    throw new Error(`Version contains an unsupported unsafe integer: ${version}`)
  }
  return { major, minor, patch, sequence }
}

function compareVersions(a, b) {
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] - b[key]
  }
  if (a.sequence === null && b.sequence !== null) return 1
  if (a.sequence !== null && b.sequence === null) return -1
  return (a.sequence ?? 0) - (b.sequence ?? 0)
}

function formatVersion({ major, minor, patch, sequence }) {
  return `${major}.${minor}.${patch}${sequence === null ? '' : `-datarose.${sequence}`}`
}

function resolveNextVersion({
  baseBump = 'none',
  releaseType = 'datarose',
  releases = [],
  currentVersion,
  preparedVersion,
} = {}) {
  if (!['none', 'patch', 'minor', 'major'].includes(baseBump)) {
    throw new Error(`Invalid base bump: ${baseBump}`)
  }
  if (!['datarose', 'stable'].includes(releaseType)) {
    throw new Error(`Invalid release type: ${releaseType}`)
  }
  const current = parseVersion(currentVersion)
  if (!current) throw new Error(`Invalid current package version: ${currentVersion}`)

  const history = []
  for (const release of releases) {
    const tag = release.tag_name || ''
    const version = tag.startsWith('v') ? tag.slice(1) : ''
    const parsed = parseVersion(version)
    if (!parsed) continue
    if (release.draft) throw new Error(`Fork release ${tag} is still a draft; finish it first`)
    if (release.prerelease !== (parsed.sequence !== null)) {
      throw new Error(`Fork release ${tag} has mismatched prerelease identity`)
    }
    if (history.some((entry) => compareVersions(entry.parsed, parsed) === 0)) {
      throw new Error(`Fork release history contains duplicate version ${version}`)
    }
    history.push({ version, parsed })
  }

  let prepared = null
  if (preparedVersion !== undefined && preparedVersion !== null) {
    prepared = parseVersion(preparedVersion)
    if (!prepared) throw new Error(`Prepared version is invalid: ${preparedVersion}`)
    if (formatVersion(current) !== preparedVersion) {
      throw new Error(
        `Prepared version ${preparedVersion} does not match package version ${currentVersion}`,
      )
    }
    if (!history.some((entry) => compareVersions(entry.parsed, prepared) === 0)) {
      throw new Error(`Prepared version ${preparedVersion} is not a published fork release`)
    }
  }

  if (!history.length && current.sequence !== null) {
    throw new Error('Current prerelease has no matching fork release history')
  }
  const latest = history.length
    ? history.reduce(
        (max, entry) => (compareVersions(entry.parsed, max) > 0 ? entry.parsed : max),
        history[0].parsed,
      )
    : current
  if (!preparedVersion && history.length && compareVersions(current, latest) !== 0) {
    throw new Error(
      `Package version ${currentVersion} does not match latest fork release ${formatVersion(latest)}`,
    )
  }
  if (prepared && compareVersions(prepared, latest) !== 0) {
    throw new Error(`Prepared version ${preparedVersion} is behind fork release history`)
  }

  let next
  if (baseBump === 'none') {
    if (releaseType === 'stable') {
      if (latest.sequence === null) {
        throw new Error('Latest fork version is already stable; choose patch, minor, or major')
      }
      next = { ...latest, sequence: null }
    } else if (!history.length) {
      next = { ...current, sequence: 1 }
    } else if (latest.sequence !== null) {
      next = { ...latest, sequence: latest.sequence + 1 }
    } else {
      next = { ...latest, patch: latest.patch + 1, sequence: 1 }
    }
  } else {
    next = {
      major: latest.major + (baseBump === 'major' ? 1 : 0),
      minor: baseBump === 'major' ? 0 : latest.minor + (baseBump === 'minor' ? 1 : 0),
      patch: ['major', 'minor'].includes(baseBump) ? 0 : latest.patch + 1,
      sequence: releaseType === 'datarose' ? 1 : null,
    }
  }

  if (Object.values(next).some((part) => part !== null && !Number.isSafeInteger(part))) {
    throw new Error('Next version would exceed supported safe integer range')
  }
  const version = formatVersion(next)
  if (history.some((entry) => compareVersions(next, entry.parsed) === 0)) {
    throw new Error(`Version ${version} already exists in fork release history`)
  }
  if (history.length && compareVersions(next, latest) <= 0) {
    throw new Error(`Next version ${version} is not newer than fork releases`)
  }
  return { version, prerelease: next.sequence !== null }
}

module.exports = { compareVersions, formatVersion, parseVersion, resolveNextVersion }
