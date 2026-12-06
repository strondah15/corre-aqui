import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { buildAdminStagingRules } from './lib/admin-staging-rules.mjs'

const [source, output, extra] = process.argv.slice(2)
if (!source || !output || extra || resolve(source) === resolve(output)) {
  throw new Error('Use node scripts/build-admin-staging-rules.mjs <rules atuais> <candidato novo>')
}
const rules = JSON.parse((await readFile(source, 'utf8')).replace(/^\uFEFF/u, ''))
await writeFile(output, JSON.stringify(buildAdminStagingRules(rules), null, 2) + '\n', { flag: 'wx' })
