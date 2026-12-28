import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import Module, { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const dbIndex = require('../electron/db/index')
const { addGame, updateGame } = require('../electron/db/games')
const { addAtlasMapping } = require('../electron/db/atlas')
const { getGame, getGames } = require('../electron/db/versions')
const { addWishlistEntry, getWishlistEntry } = require('../electron/db/wishlist')
const handlers = new Map()
const send = vi.fn()
let dir

// Give the real importer a disposable SQLite database so tests observe the
// Library state rather than inferring it from mocked calls to insert helpers.
const run = (sql, params = []) => new Promise((resolve, reject) => {
  dbIndex.db.run(sql, params, (err) => err ? reject(err) : resolve())
})

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-add-catalog-'))
  const load = Module._load
  Module._load = function (name, ...args) {
    if (name === 'electron') return {
      app: { getPath: () => dir, getAppPath: () => dir },
      ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
      BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send } }] },
    }
    return load.call(this, name, ...args)
  }
  try {
    require('../electron/ipc/importer')({ addGame, updateGame, addAtlasMapping, dataDir: dir })
  } finally {
    Module._load = load
  }
  dbIndex.initializeDatabase(dir)
  await vi.waitFor(() => run('SELECT 1 FROM wishlist_entries'))
})

afterAll(async () => {
  if (dbIndex.db) await new Promise((resolve) => dbIndex.db.close(resolve))
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
})

// Through IPC so this catches a disconnected renderer-to-library feature.
const addCatalogToLibrary = (ref) => handlers.get('add-catalog-to-library')({}, ref)

test('adds one uninstalled Library title and clears the matching Wishlist entry', async () => {
  await run("INSERT INTO atlas_data (atlas_id, title, creator, version) VALUES (700, 'Catalog game', 'Studio', '2.0')")
  await addWishlistEntry({ atlas_id: 700, title: 'Catalog game', creator: 'Studio' })
  await addWishlistEntry({ f95_id: 702, title: 'Other wishlist game' })
  // This additional identifier must not change which persisted Wishlist key is removed.
  await run('INSERT INTO f95_zone_data (f95_id, atlas_id) VALUES (701, 700)')
  const [first, second] = await Promise.all([
    addCatalogToLibrary('catalog:700'),
    addCatalogToLibrary('catalog:700'),
  ])
  expect(first).toMatchObject({ success: true })
  expect(second).toMatchObject({ success: true, recordId: first.recordId })
  // The Library renderer uses game-imported to insert a previously unknown id.
  expect(send).toHaveBeenCalledWith('game-imported', first.recordId)
  expect(send).toHaveBeenCalledWith('wishlist-updated', { source: 'catalog-promotion' })
  expect(await getWishlistEntry({ atlas_id: 700 })).toBeNull()
  expect(await getWishlistEntry({ f95_id: 702 })).not.toBeNull()
  const library = await getGames(dir, true, 0, null, { includeUninstalled: true })
  expect(library.filter((game) => game.atlas_id === 700)).toEqual([
    expect.objectContaining({ title: 'Catalog game', hasInstalledVersion: false, versions: [] }),
  ])
  const installed = await getGames(dir, true, 0, null, { includeUninstalled: false })
  expect(installed.some((game) => game.record_id === first.recordId)).toBe(false)
})

test('a failed mapping rolls back the new library record and preserves Wishlist', async () => {
  await run("INSERT INTO atlas_data (atlas_id, title, creator) VALUES (703, 'Unmapped game', 'Studio')")
  await addWishlistEntry({ atlas_id: 703, title: 'Unmapped game', creator: 'Studio' })
  await run("CREATE TRIGGER fail_test_mapping BEFORE INSERT ON atlas_mappings WHEN NEW.atlas_id = 703 BEGIN SELECT RAISE(ABORT, 'test mapping failure'); END")
  expect(await addCatalogToLibrary('catalog:703')).toMatchObject({ success: false })
  expect(await getWishlistEntry({ atlas_id: 703 })).not.toBeNull()
  const library = await getGames(dir, true, 0, null, { includeUninstalled: true })
  expect(library.some((game) => game.title === 'Unmapped game')).toBe(false)
})

test('an existing record keeps its original versions and identity', async () => {
  await run("INSERT INTO atlas_data (atlas_id, title, creator) VALUES (704, 'Local game', 'Studio')")
  const recordId = await addGame({ title: 'Local game', creator: 'Studio', engine: 'RenPy' })
  await addAtlasMapping(recordId, 704)
  await run("INSERT INTO versions (record_id, version, game_path) VALUES (?, 'Old build', '')", [recordId])
  expect(await addCatalogToLibrary('catalog:704')).toMatchObject({ success: true, recordId })
  const game = await getGame(recordId, dir, true)
  expect(game.atlas_id).toBe(704)
  expect(game.versions.map((version) => version.version)).toEqual(['Old build'])
})

test('an orphaned store title can be added using its own catalog identity', async () => {
  await run("INSERT INTO gog_data (gog_id, atlas_id, title, developer) VALUES (705, 705, 'Independent title', 'Studio')")
  const result = await addCatalogToLibrary('catalog:gog:705')
  expect(result).toMatchObject({ success: true })
  expect(await getGame(result.recordId, dir, true)).toMatchObject({
    title: 'Independent title', gog_id: 705, hasInstalledVersion: false, versions: [],
  })
})
