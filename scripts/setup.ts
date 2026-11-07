/**
 * `pnpm run setup`: Notify on your own Cloudflare account in one command. Checks wrangler can act (a login or
 * CLOUDFLARE_API_TOKEN), pins your account in wrangler.jsonc, creates (or finds) the D1 database and writes its id,
 * picks the URL (`--domain notify.example.com`, else your workers.dev subdomain), applies migrations and deploys, and
 * sets API_KEYS (printing a new key once), CALLBACK_SIGNING_KEY and PUBLIC_HOST. Run it again any time: each step skips what is
 * done. On an account other than the one pinned, the database id and custom domain in the file are someone else's, so
 * setup makes its own database and serves on workers.dev unless `--domain` is given. `--dry-run` runs nothing and changes nothing: it prints the plan.
 *
 *   pnpm run setup -- --dry-run
 *   CLOUDFLARE_ACCOUNT_ID=… pnpm run setup -- --domain notify.example.com
 *
 * (`pnpm setup` is pnpm's own command; use `pnpm run setup`.)
 */
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const PLACEHOLDER_DATABASE_ID = '00000000-0000-0000-0000-000000000000'
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/

export type Config = { name?: string; accountId?: string; databaseName?: string; databaseId?: string; workersDev?: boolean; domain?: string }

const field = (text: string, key: string) => text.match(new RegExp(`^(?!\\s*//).*"${key}"\\s*:\\s*"([^"]*)"`, 'm'))?.[1]

/** What setup needs from wrangler.jsonc; commented-out lines don't count. */
export const readConfig = (text: string): Config => ({
  name: field(text, 'name'),
  accountId: field(text, 'account_id'),
  databaseName: field(text, 'database_name'),
  databaseId: field(text, 'database_id'),
  workersDev: text.match(/^(?!\s*\/\/).*"workers_dev"\s*:\s*(true|false)/m)?.[1] === 'true',
  domain: text.match(/^(?!\s*\/\/)\s*"routes"\s*:\s*\[\s*\{\s*"pattern"\s*:\s*"([^"]+)"/m)?.[1],
})

/** Writes values into wrangler.jsonc in place, keeping its comments and layout. */
export const patchConfig = (text: string, change: { accountId?: string; databaseId?: string; workersDev?: boolean; domain?: string | null }) => {
  let out = text
  if (change.accountId) {
    out = /^\s*\/?\/?\s*"account_id"/m.test(out)
      ? out.replace(/^(\s*)(?:\/\/\s*)?"account_id"\s*:\s*"[^"]*",/m, `$1"account_id": "${change.accountId}",`)
      : out.replace(/^(\s*)"main"\s*:\s*("[^"]*",)/m, `$1"main": $2\n$1"account_id": "${change.accountId}",`)
  }
  if (change.databaseId) out = out.replace(/("database_id"\s*:\s*")[^"]*(")/, `$1${change.databaseId}$2`)
  if (change.workersDev !== undefined) out = out.replace(/("workers_dev"\s*:\s*)(true|false)/, `$1${change.workersDev}`)
  if (change.domain === null) out = out.replace(/^(\s*)("routes"\s*:)/m, '$1// $2')
  if (change.domain) {
    const route = `"routes": [{ "pattern": "${change.domain}", "custom_domain": true }],`
    out = /^\s*(\/\/\s*)?"routes"\s*:/m.test(out) ? out.replace(/^(\s*)(?:\/\/\s*)?"routes"\s*:.*$/m, `$1${route}`) : out.replace(/^(\s*)("d1_databases")/m, `$1${route}\n$1$2`)
  }
  return out
}

/** The database id in `wrangler d1 create` output (TOML or JSON snippet, whichever wrangler prints). */
export const databaseIdFrom = (output: string) => output.match(new RegExp(`database_id["\\s=:]+"?(${UUID.source})`))?.[1]

/** A database by name in `wrangler d1 list --json`. */
export const findDatabase = (listJson: string, name: string) => {
  const list = JSON.parse(listJson) as { name: string; uuid: string }[]
  return list.find((database) => database.name === name)?.uuid
}

export const mintKey = () => {
  const key = `ntf_${randomBytes(24).toString('base64url')}`
  return { key, hash: createHash('sha256').update(key).digest('hex') }
}

export type Step = { title: string; run: string[]; skip?: string }

/** The steps for a config and the secrets the Worker already has; pure, so `--dry-run` and the tests see the same plan. */
export const planSetup = ({ config, accountId, domain, secrets }: { config: Config; accountId?: string; domain?: string; secrets: string[] | null }): Step[] => {
  const otherAccount = Boolean(accountId && config.accountId && accountId !== config.accountId)
  const hasDatabase = !otherAccount && Boolean(config.databaseId && config.databaseId !== PLACEHOLDER_DATABASE_ID)
  const configDomain = otherAccount ? undefined : config.domain
  const url = domain ?? configDomain
  return [
    { title: 'Check wrangler can act (login or CLOUDFLARE_API_TOKEN)', run: ['wrangler', 'whoami'] },
    { title: `Pin account_id ${accountId ?? '(asked)'} in wrangler.jsonc`, run: [], ...(accountId && accountId === config.accountId ? { skip: 'already pinned' } : {}) },
    { title: `Find or create D1 database ${config.databaseName} and write its id`, run: ['wrangler', 'd1', 'create', config.databaseName ?? 'notify-db'], ...(hasDatabase ? { skip: `database_id is ${config.databaseId}` } : {}) },
    url
      ? { title: `Serve on the custom domain ${url}`, run: [], ...(configDomain === url ? { skip: 'route already set' } : {}) }
      : { title: 'Serve on your workers.dev subdomain (no --domain given)', run: [], ...(config.workersDev ? { skip: 'workers_dev already true' } : {}) },
    { title: 'Write the guide and D1 migrations, apply them remotely, deploy', run: ['pnpm', 'run', 'deploy'] },
    { title: 'Set API_KEYS (a new key, printed once)', run: ['wrangler', 'secret', 'bulk'], ...(secrets?.includes('API_KEYS') ? { skip: 'API_KEYS is set; add a key by appending name:sha256 to it' } : {}) },
    { title: 'Set CALLBACK_SIGNING_KEY', run: ['wrangler', 'secret', 'bulk'], ...(secrets?.includes('CALLBACK_SIGNING_KEY') ? { skip: 'already set' } : {}) },
    { title: `Set PUBLIC_HOST to ${url ?? 'the workers.dev host'}`, run: ['wrangler', 'secret', 'bulk'] },
  ]
}

const wrangler = (args: string[], capture = false) => {
  const result = spawnSync('npx', ['wrangler', ...args], { stdio: capture ? ['inherit', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`wrangler ${args.join(' ')} failed (exit ${result.status})`)
  return result.stdout ?? ''
}

const main = async () => {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const option = (name: string) => {
    const at = args.indexOf(`--${name}`)
    return at >= 0 ? args[at + 1] : undefined
  }
  const configPath = fileURLToPath(new URL('../wrangler.jsonc', import.meta.url))
  let text = readFileSync(configPath, 'utf8')
  let config = readConfig(text)
  const domain = option('domain')
  let accountId = option('account') ?? process.env.CLOUDFLARE_ACCOUNT_ID

  if (dryRun) {
    console.log(`Dry run: nothing is run or written. Config: ${JSON.stringify(config)}`)
    for (const [index, step] of planSetup({ config, accountId, domain, secrets: null }).entries())
      console.log(`${index + 1}. ${step.title}${step.skip ? ` — skip: ${step.skip}` : step.run.length ? ` — would run: ${step.run.join(' ')}` : ' — would edit wrangler.jsonc'}`)
    console.log('Secrets are checked with `wrangler secret list` on a real run; a dry run assumes none are set.')
    return
  }

  if (!process.env.CLOUDFLARE_API_TOKEN) wrangler(['whoami'])
  if (!accountId) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout })
    accountId = (await prompt.question(`Cloudflare account id${config.accountId ? ` [${config.accountId}]` : ''}: `)).trim() || config.accountId
    prompt.close()
  }
  if (!accountId || !/^[0-9a-f]{32}$/.test(accountId)) throw new Error('An account id is 32 hex characters: pass --account <id> or set CLOUDFLARE_ACCOUNT_ID.')
  process.env.CLOUDFLARE_ACCOUNT_ID = accountId
  const save = (change: Parameters<typeof patchConfig>[1]) => {
    text = patchConfig(text, change)
    writeFileSync(configPath, text)
    config = readConfig(text)
  }
  // Another account: the database id and custom domain in the file belong to the account that was pinned
  if (accountId !== config.accountId) save(config.accountId ? { accountId, databaseId: PLACEHOLDER_DATABASE_ID, domain: null } : { accountId })

  if (!config.databaseId || config.databaseId === PLACEHOLDER_DATABASE_ID) {
    const name = config.databaseName ?? 'notify-db'
    const databaseId = findDatabase(wrangler(['d1', 'list', '--json'], true), name) ?? databaseIdFrom(wrangler(['d1', 'create', name], true))
    if (!databaseId) throw new Error(`Couldn't read the id of D1 database ${name}; put it in wrangler.jsonc by hand and run setup again.`)
    save({ databaseId })
  }
  if (domain && domain !== config.domain) save({ domain })
  else if (!domain && !config.domain && !config.workersDev) save({ workersDev: true })

  const deployed = spawnSync('pnpm', ['run', 'deploy'], { stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8' })
  process.stdout.write(deployed.stdout ?? '')
  if (deployed.status !== 0) throw new Error('Deploy failed; fix the error above and run setup again (finished steps are skipped).')

  const url = (domain ?? config.domain) ? `https://${domain ?? config.domain}` : (deployed.stdout ?? '').match(/https:\/\/\S+\.workers\.dev/)?.[0]
  const secrets = (JSON.parse(wrangler(['secret', 'list', '--format', 'json'], true) || '[]') as { name: string }[]).map((secret) => secret.name)
  const minted = secrets.includes('API_KEYS') ? undefined : mintKey()
  // PUBLIC_HOST: the MCP endpoint's allowed Origin host and the host the MCP skills name
  const values = { ...(url ? { PUBLIC_HOST: new URL(url).host } : {}), ...(minted ? { API_KEYS: `owner:${minted.hash}` } : {}), ...(secrets.includes('CALLBACK_SIGNING_KEY') ? {} : { CALLBACK_SIGNING_KEY: randomBytes(32).toString('hex') }) }
  if (Object.keys(values).length) {
    const result = spawnSync('npx', ['wrangler', 'secret', 'bulk'], { input: JSON.stringify(values), stdio: ['pipe', 'inherit', 'inherit'] })
    if (result.status !== 0) throw new Error('Setting secrets failed; run setup again.')
  }
  console.log(`\nNotify is up${url ? ` at ${url}` : ''}. Guide: ${url ?? '<your url>'}/llms.txt · MCP: ${url ?? '<your url>'}/mcp`)
  if (minted) console.log(`Your API key (shown once, store it now): ${minted.key}`)
  if (values.CALLBACK_SIGNING_KEY) console.log(`CALLBACK_SIGNING_KEY (verifies callbacks; shown once): ${values.CALLBACK_SIGNING_KEY}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error) => {
    console.error(`setup: ${(error as Error).message}`)
    process.exit(1)
  })
