import { test, expect, beforeAll, afterAll, vi } from 'vitest'
import Module, { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const ini = require('ini')
const dbIndex = require('../electron/db/index.js')
const { getGames, getCatalogGames } = require('../electron/db/versions.js')
const { addWishlistEntry, getWishlistEntries } = require('../electron/db/wishlist.js')
const { getCatalogIndexStatus, rebuildCatalogIndex } = require('../electron/db/catalogIndex.js')
const { buildDefaultConfig, mergeWithDefaults } = require('../electron/config/configSchema.js')

const handlers = new Map()
const send = vi.fn()
let ctx

// Use both real SQLite Browse paths and real config persistence behind the IPC boundary.
const run = (sql, params = []) => new Promise((resolve, reject) => {
  dbIndex.db.run(sql, params, (err) => err ? reject(err) : resolve())
})

beforeAll(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-browse-rules-'))
  ctx = {
    dataDir,
    configPath: path.join(dataDir, 'config.ini'),
    appConfig: buildDefaultConfig(dataDir),
    getAssetBasePath: () => dataDir,
    getMediaStorageMode: () => 'stream',
    getMetadataSourceOrder: () => ['atlas', 'f95'],
    getGames, getCatalogGames, getWishlistEntries,
  }

  const load = Module._load
  Module._load = function (name, ...args) {
    if (name === 'electron') {
      return {
        app: {}, shell: {},
        ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
        BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send } }] },
      }
    }
    return load.call(this, name, ...args)
  }
  try {
    require('../electron/ipc/settings.js')(ctx)
    require('../electron/ipc/games.js').registerGamesHandlers(ctx)
  } finally {
    Module._load = load
  }

  dbIndex.initializeDatabase(dataDir)
  await vi.waitFor(() => run('SELECT 1 FROM blacklist_entries'))
  for (const values of [
    [1, 'Allowed', null, null, null],
    [2, 'Blocked by tag', null, null, null],
    [3, 'Blocked by engine', 'Unity', null, null],
    [4, 'Blocked by category', null, 'VN', null],
    [5, 'Blocked by status', null, null, 'Abandoned'],
    [6, 'Allowed similar tag', null, null, null],
  ]) {
    await run('INSERT INTO atlas_data (atlas_id, title, engine, category, status) VALUES (?, ?, ?, ?, ?)', values)
  }
  await run("INSERT INTO f95_zone_data (f95_id, atlas_id, tags) VALUES (102, 2, 'Slow-Burn'), (106, 6, 'Slow burn extra')")
  await run("INSERT INTO games (record_id, title, creator, engine) VALUES (9003, 'Blocked by engine', 'Dev', 'Unity')")
  await run('INSERT INTO atlas_mappings (record_id, atlas_id) VALUES (9003, 3)')
  await addWishlistEntry({ atlas_id: 4, title: 'Blocked by category' })
})

afterAll(async () => {
  if (dbIndex.db) await new Promise((resolve) => dbIndex.db.close(resolve))
  if (ctx) fs.rmSync(ctx.dataDir, { recursive: true, force: true })
})

// Invoke the same main-process entry points that the preload exposes.
const invoke = async (channel, args) => handlers.get(channel)({}, args)
const browse = (args = {}) => invoke('get-catalog-games', {
  includeTotal: true, filters: { browseSort: 'newReleaseAsc' }, ...args,
})
const ids = (result) => result.games.map((game) => Number(game.atlas_id))

test('persisted rules scope both Browse query paths without removing Library or Wishlist entries', async () => {
  const staleConfig = await invoke('get-settings')
  const rules = [
    { type: 'tag', value: 'Slow_burn' },
    { type: 'engine', value: ' unity ' },
    { type: 'category', value: 'VN' },
    { type: 'status', value: 'Abandoned' },
  ]
  for (const rule of rules) await invoke('browse-blacklist-edit-rule', { action: 'add', ...rule })
  await invoke('browse-blacklist-edit-rule', { action: 'add', type: 'tag', value: 'slow-burn' })
  expect(send.mock.calls.filter(([channel]) => channel === 'blacklist-updated')).toEqual(
    Array(4).fill(['blacklist-updated', { removedFromWishlist: false }]),
  )
  expect(await invoke('save-settings', staleConfig)).toEqual({ success: true })
  ctx.appConfig = mergeWithDefaults(ini.parse(fs.readFileSync(ctx.configPath, 'utf8')), buildDefaultConfig(ctx.dataDir))
  expect(await invoke('browse-blacklist-rules')).toEqual(rules.map((rule) => ({ ...rule, value: rule.value.trim() })))

  expect((await getCatalogIndexStatus()).ready).toBe(false)
  const fallback = await browse()
  expect(ids(fallback)).toEqual([1, 6])
  expect(fallback.total).toBe(2)
  expect(await invoke('get-catalog-count')).toEqual({ total: 2 })

  await rebuildCatalogIndex()
  expect((await getCatalogIndexStatus()).ready).toBe(true)
  const indexed = await browse()
  expect(ids(indexed)).toEqual([1, 6])
  expect(indexed.total).toBe(2)
  expect(ids(await browse({ offset: 1 }))).toEqual([6])
  expect(await invoke('get-catalog-count')).toEqual({ total: 2 })
  expect(await invoke('get-catalog-count', { filters: { engine: ['Unity'] } })).toEqual({ total: 0 })
  expect(await invoke('get-catalog-count', { filters: { excludedTags: ['slow burn extra'] } })).toEqual({ total: 1 })
  expect((await browse({ search: { text: 'Blocked' } })).total).toBe(0)

  expect((await invoke('wishlist-list')).map((game) => game.title)).toEqual(['Blocked by category'])
  expect((await invoke('get-games', { includeUninstalled: true })).map((game) => game.title)).toEqual(['Blocked by engine'])
  await invoke('browse-blacklist-edit-rule', { action: 'remove', type: 'tag', value: 'Slow burn' })
  expect(await invoke('get-catalog-count')).toEqual({ total: 3 })
  expect(ids(await browse())).toEqual([1, 2, 6])
})
