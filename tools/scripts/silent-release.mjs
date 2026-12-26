/**
 * Builds `frontend` and publishes it to the root of `gh-pages`, without a version bump or a GitHub release.
 * The commit in `gh-pages` names the published commit, so it is possible to tell what is not released yet.
 */

import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const run = (command) => execSync(command, { stdio: 'inherit' })
const read = (command) => execSync(command, { encoding: 'utf8' }).trim()

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const commit = read('git rev-parse HEAD')
const dirty = read('git status --porcelain --untracked-files=no')
  ? '-dirty'
  : ''
const message = `deploy: version ${version} ${commit}${dirty}`

run('yarn nx build frontend')
// `beta/` is published separately, by `deploy-frontend.yml`
run(
  `yarn gh-pages -d dist/apps/frontend --remote origin --remove "./!(beta)" --silent -m "${message}"`
)
console.log(message)
