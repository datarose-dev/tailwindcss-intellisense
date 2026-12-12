import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'

const directory = resolve('packages/vscode-tailwindcss')
execFileSync('pnpm', ['run', 'package'], { cwd: directory, stdio: 'inherit' })
const packages = readdirSync(directory).filter((file) => file.endsWith('.vsix'))
if (packages.length !== 1) throw new Error(`Expected one VSIX package; found ${packages.length}`)
