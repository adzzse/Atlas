import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const { archiveStagePath, placeArchiveLayout, planArchiveLayout } = require('../electron/library/archiveLayout')

let root
const game = { title: 'Forbidden Thoughts', version: 'Chapter 2' }

beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-archive-layout-')) })
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })

// Fixture files stand in for executable and data files from two real archives.
async function prepareFlatInstall(source = 'download') {
  const game_path = path.join(root, game.title)
  await fs.mkdir(game_path)
  const exec_path = path.join(game_path, 'game.exe')
  await fs.writeFile(exec_path, 'chapter one')
  return { version_id: 1, version: 'Chapter 1', game_path, exec_path, source }
}

describe('multi-version archive installation', () => {
  it('uses the normal template for the first install or when replacing', async () => {
    const plan = { root, game, format: '{title}', multiFormat: '{title}/{version}' }
    expect(planArchiveLayout({ ...plan, add: true, versions: [] })).toEqual({ path: path.join(root, game.title) })
    const previous = await prepareFlatInstall()
    expect(planArchiveLayout({ ...plan, add: false, versions: [previous] })).toEqual({ path: previous.game_path })
  })

  it('keeps manually managed folders and versions already organized by chapter in place', async () => {
    const previous = await prepareFlatInstall(null)
    const plan = { root, game, format: '{title}', multiFormat: '{title}/{version}', add: true }
    const manual = planArchiveLayout({ ...plan, versions: [previous] })
    expect(manual.move).toBeFalsy()
    expect(manual.path).toBe(path.join(root, game.title + ' (versions)', game.version))
    const chapter = path.join(previous.game_path, previous.version)
    await fs.mkdir(chapter)
    const layout = planArchiveLayout({ ...plan, versions: [{ ...previous, game_path: chapter, source: 'archive' }] })
    expect(layout.move).toBeFalsy()
    expect(layout.path).toBe(path.join(previous.game_path, game.version))
  })

  it.each([false, true])('preserves both versions and restores the old folder on a write failure (%s)', async (fail) => {
    const previous = await prepareFlatInstall()
    const layout = planArchiveLayout({
      root, game, format: '{title}', multiFormat: '{title}/{version}', add: true, versions: [previous],
    })
    const stagedPath = archiveStagePath(root)
    await fs.mkdir(stagedPath)
    await fs.writeFile(path.join(stagedPath, 'game.exe'), 'chapter two')
    const save = placeArchiveLayout({
      layout, stagedPath, finalPath: layout.path,
      persist: async (place) => {
        expect(await fs.readFile(previous.exec_path, 'utf8')).toBe('chapter one')
        await place()
        if (fail) throw new Error('write failed')
      },
    })
    if (fail) {
      await expect(save).rejects.toThrow('write failed')
      expect(await fs.readFile(previous.exec_path, 'utf8')).toBe('chapter one')
      expect(await fs.readFile(path.join(stagedPath, 'game.exe'), 'utf8')).toBe('chapter two')
    } else {
      await save
      expect(await fs.readFile(path.join(layout.move.to, 'game.exe'), 'utf8')).toBe('chapter one')
      expect(await fs.readFile(path.join(layout.path, 'game.exe'), 'utf8')).toBe('chapter two')
      await expect(fs.stat(previous.exec_path)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })
})

it('updates the real version row without changing play history and rolls back a rejected add', async () => {
  const dbIndex = require('../electron/db/index')
  const { addVersion } = require('../electron/db/versions')
  const { archiveInstallLayout, saveArchiveVersion } = require('../electron/ipc/importer').__testables
  const previous = await prepareFlatInstall()
  const data = path.join(root, 'database')
  await fs.mkdir(data)
  dbIndex.initializeDatabase(data)
  const db = dbIndex.db
  const run = (sql, params = []) => new Promise((resolve, reject) => {
    db.run(sql, params, (error) => error ? reject(error) : resolve())
  })
  const rows = () => new Promise((resolve, reject) => {
    db.all('SELECT rowid AS id, version, game_path, exec_path, version_playtime, playstate FROM versions ORDER BY rowid',
      (error, result) => error ? reject(error) : resolve(result))
  })
  try {
    await run('INSERT INTO games (record_id, title, creator, engine) VALUES (1, ?, ?, ?)', [game.title, 'Fixture', 'RenPy'])
    await run(`INSERT INTO versions (record_id, version, game_path, exec_path, source, version_playtime, playstate)
      VALUES (1, ?, ?, ?, 'download', 120, 'finished')`, [previous.version, previous.game_path, previous.exec_path])
    const before = await rows()
    const layout = await archiveInstallLayout({
      root, format: '{title}', game, recordId: 1, add: true,
      config: { Library: { multiVersionLibraryFolderStructure: '{title}/{version}' } },
    })
    await fs.mkdir(layout.extractionPath)
    const executable = path.join(layout.extractionPath, 'game.exe')
    await fs.writeFile(executable, 'chapter two')
    const newVersion = { version: game.version, folder: layout.extractionPath, execPath: executable, folderSize: 11 }

    await expect(saveArchiveVersion(layout, layout.extractionPath, newVersion, 1, async (entry, id) => {
      await addVersion(entry, id)
      throw new Error('could not commit new version')
    })).rejects.toThrow('could not commit new version')
    expect(await rows()).toEqual(before)
    expect(await fs.readFile(previous.exec_path, 'utf8')).toBe('chapter one')

    await saveArchiveVersion(layout, layout.extractionPath, newVersion, 1, addVersion)
    expect(await rows()).toEqual([
      { ...before[0], game_path: layout.move.to, exec_path: path.join(layout.move.to, 'game.exe') },
      expect.objectContaining({ version: game.version, game_path: layout.path, exec_path: path.join(layout.path, 'game.exe') }),
    ])
  } finally {
    await new Promise((resolve, reject) => db.close((error) => error ? reject(error) : resolve()))
  }
})
