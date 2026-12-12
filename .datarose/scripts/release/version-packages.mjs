// Set all public workspace versions to one stable or Datarose prerelease version.
// Usage: node ./.datarose/scripts/release/version-packages.mjs <version>

import fs from 'node:fs/promises'
import path from 'node:path'
import url from 'node:url'
import prettier from 'prettier'
import versionHelper from './version.cjs'

const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '../../..')
const version = process.argv[2]

if (!version || !versionHelper.parseVersion(version)) {
  console.error('Expected an explicit stable or datarose prerelease version')
  process.exit(1)
}

let count = 0
for (let entry of await fs.readdir(path.resolve(root, 'packages'))) {
  const pkgPath = path.resolve(root, 'packages', entry, 'package.json')
  if (!(await fs.stat(pkgPath).catch(() => null))?.isFile()) continue
  const pkg = await fs.readFile(pkgPath, 'utf8').then(JSON.parse)
  if (pkg.private) continue

  pkg.version = version
  await fs.writeFile(
    pkgPath,
    await prettier
      .format(JSON.stringify(pkg, null, 2), { filepath: pkgPath })
      .then((x) => `${x.trim()}\n`),
  )
  console.log(`${pkg.name}@${version}`)
  count++
}

if (count === 0) throw new Error('No public package manifests found')
console.log('Done.')
