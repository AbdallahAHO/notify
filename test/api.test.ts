import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createApp, TOOLS } from '../src/app.js'
import { FEATURES } from '../src/features/index.js'
import { guideFiles, guideModuleSource, hashApiKey, testDb } from '../src/kit/index.js'
import { cliGaps, guideGaps, guideRoutes, lintOpenApi, toolRoutes, toolsRun } from '../src/kit/testing/index.js'

const GUIDE_DIR = fileURLToPath(new URL('../guide', import.meta.url))
const KEY = 'test-key'
const headers = { authorization: `Bearer ${KEY}` }
const app = await createApp({ db: await testDb(), env: { API_KEYS: `tester:${hashApiKey(KEY)}` } })
const request = async (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { ...headers, 'content-type': 'application/json', ...(init.headers as Record<string, string>) } })
const doc = async () => (await app.request('/openapi.json', { headers })).json()

describe('the API', () => {
  it('documents every route to the standard, and every tool lands on one', async () => {
    expect(lintOpenApi(await doc())).toEqual([])
    expect(toolRoutes(TOOLS, await doc())).toEqual([])
    expect(cliGaps({ tools: TOOLS })).toEqual([])
  })

  it('runs every MCP tool against its route', async () => {
    const samples = Object.assign({}, ...(await Promise.all(FEATURES.map((feature) => feature.samples(request)))))
    expect(await toolsRun(TOOLS, app, samples, { headers })).toEqual([])
  })

  it('fills every placeholder in the agent guide', async () => {
    expect(guideGaps(guideFiles(GUIDE_DIR), {}, { doc: await doc(), tools: TOOLS })).toEqual([])
    expect(guideRoutes(guideFiles(GUIDE_DIR), await doc())).toEqual([])
  })

  it('serves the guide folder as it is now (run `pnpm guide` after editing guide/)', () => {
    expect(readFileSync(new URL('../src/guide.gen.ts', import.meta.url), 'utf8')).toBe(guideModuleSource(guideFiles(GUIDE_DIR)))
  })
})

describe('the device channel', () => {
  // A socket taken with ws.accept() never hibernates and bills every connected second; only ctx.acceptWebSocket may
  it('accepts WebSockets only through the hibernation API', () => {
    const offenders = readdirSync(fileURLToPath(new URL('../src', import.meta.url)), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts'))
      .flatMap((file) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8').split('\n').map((line, index) => ({ file, line, index })))
      .filter(({ line }) => /\.accept\(/.test(line.replace(/acceptWebSocket\(/g, '')))
      .map(({ file, index }) => `src/${file}:${index + 1}`)
    expect(offenders).toEqual([])
  })
})
