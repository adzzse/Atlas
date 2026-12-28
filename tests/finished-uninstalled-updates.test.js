import { afterAll, beforeAll, expect, test } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dbIndex = require('../electron/db/index')
const { addGame } = require('../electron/db/games')
const { getGame, getGames } = require('../electron/db/versions')

const run = (sql, params) => new Promise((resolve, reject) => {
  dbIndex.db.run(sql, params, (error) => error ? reject(error) : resolve())
})

let dir

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-finished-updates-'))
  dbIndex.initializeDatabase(dir)
  await new Promise((resolve) => setTimeout(resolve, 300))
})

afterAll(async () => {
  await new Promise((resolve, reject) => {
    dbIndex.db.close((error) => error ? reject(error) : resolve())
  })
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a description copied during catalog import does not override the F95 overview', async () => {
  const description = 'The travelers arrive at'
  const recordId = await addGame({ title: 'Imported F95 game', creator: 'Test studio', engine: 'RenPy' })
  await run('UPDATE games SET description = ? WHERE record_id = ?', [description, recordId])
  await run('INSERT INTO atlas_data (atlas_id, title, overview) VALUES (?, ?, ?)', [90000, 'Imported F95 game', description])
  await run('INSERT INTO atlas_mappings (record_id, atlas_id) VALUES (?, ?)', [recordId, 90000])

  expect(await getGame(recordId, dir, true)).toMatchObject({ overview: description, has_local_overview: 0 })
  const library = await getGames(dir, true, 0, null, { includeUninstalled: true })
  expect(library.find((game) => game.record_id === recordId)).toMatchObject({ has_local_overview: 0 })

  // An explicit edit remains authoritative, including when it equals the catalog.
  await run('INSERT INTO game_metadata_overrides (record_id, overview) VALUES (?, ?)', [recordId, description])
  expect(await getGame(recordId, dir, true)).toMatchObject({ has_local_overview: 1 })
})

let sequence = 0

test.each([
  ['finished', '1.0', '1.1', ['1.0', '1.1'], false, true],
  ['finished', null, '1.1', ['1.0'], false, true],
  ['finished', '1.0', '1.0', ['1.0'], false, false],
  ['finished', null, '1.1', [], false, false],
  ['played', '1.0', '1.1', ['1.0'], false, false],
  ['finished', '1.0', '1.1', ['1.0', '1.1'], true, false],
])('Library and detail update for %s with last played %s, latest %s, versions %j and installed %s', async (
  playstate, lastPlayed, latest, versions, installed, available,
) => {
  const title = `Update history example ${++sequence}`
  const recordId = await addGame({ title, creator: 'Test studio', engine: 'RenPy' })
  const atlasId = 91000 + recordId
  await run('INSERT INTO atlas_data (atlas_id, title, version) VALUES (?, ?, ?)', [atlasId, title, latest])
  await run('INSERT INTO atlas_mappings (record_id, atlas_id) VALUES (?, ?)', [recordId, atlasId])
  await run('UPDATE games SET playstate = ?, last_played_version = ? WHERE record_id = ?', [playstate, lastPlayed, recordId])
  for (const version of versions) {
    const gamePath = path.join(dir, String(recordId), version)
    if (installed) fs.mkdirSync(gamePath, { recursive: true })
    await run('INSERT INTO versions (record_id, version, game_path) VALUES (?, ?, ?)', [recordId, version, gamePath])
  }

  const detail = await getGame(recordId, dir, true)
  const library = await getGames(dir, true, 0, null, { includeUninstalled: true })
  const card = library.find((game) => game.record_id === recordId)
  expect([detail, card].map((game) => ({
    installed: game.hasInstalledVersion,
    available: game.isUpdateAvailable,
  }))).toEqual(Array(2).fill({ installed, available }))
})
