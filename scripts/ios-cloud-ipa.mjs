import fs from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const REPO = process.env.KIVIO_MOBILE_REPO || 'kivio-app/kivio-mobile'
const WORKFLOW = 'ios-sideload-ipa.yml'
const ARTIFACT = 'kivio-ios-unsigned-sideload-ipa'

function run(bin, args, options = {}) {
  return execFileSync(bin, args, { encoding: 'utf8', ...options }).trim()
}

function listRuns() {
  const raw = run('gh', [
    'run',
    'list',
    '--repo',
    REPO,
    '--workflow',
    WORKFLOW,
    '--branch',
    branch,
    '--limit',
    '10',
    '--json',
    'databaseId,createdAt,status',
  ])
  return JSON.parse(raw)
}

const branch = process.argv[2] || run('git', ['rev-parse', '--abbrev-ref', 'HEAD'])
const existingIds = new Set(listRuns().map((item) => String(item.databaseId)))
console.log(`Triggering macOS Xcode IPA build (${WORKFLOW}) on branch '${branch}'...`)
const startedAt = Date.now() - 120_000
execFileSync('gh', ['workflow', 'run', WORKFLOW, '--repo', REPO, '--ref', branch], {
  stdio: 'inherit',
})

let runId = ''
for (let attempt = 0; attempt < 24 && !runId; attempt++) {
  await new Promise((r) => setTimeout(r, 2500))
  const list = listRuns()
  const match = list.find(
    (item) => !existingIds.has(String(item.databaseId)) && Date.parse(item.createdAt) >= startedAt,
  )
  if (match) runId = String(match.databaseId)
}
if (!runId) throw new Error('Timed out waiting for GitHub Actions run to appear')

console.log(`Watching iOS build run #${runId}...`)
execFileSync('gh', ['run', 'watch', runId, '--repo', REPO, '--exit-status'], {
  stdio: 'inherit',
})

const outDir = join(process.cwd(), 'artifacts')
fs.mkdirSync(outDir, { recursive: true })
execFileSync(
  'gh',
  ['run', 'download', runId, '--repo', REPO, '--name', ARTIFACT, '--dir', outDir],
  { stdio: 'inherit' },
)
console.log(`Downloaded unsigned sideload IPA to ${outDir}`)
