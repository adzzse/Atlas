import { describe, it, expect } from 'vitest'
const fs = require('fs')
const os = require('os')
const path = require('path')
const sqlite3 = require('sqlite3').verbose()

const dbIndex = require('../electron/db/index.js')
const { addGame, deleteGameCompletely } = require('../electron/db/games.js')
const { runClientAudit, repairClientAuditSection } = require('../electron/db/clientAudit.js')

const freshDataDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-delete-game-'))

const openFreshDatabase = async () => {
  const dataDir = freshDataDir()
  dbIndex.initializeDatabase(dataDir)
  return dataDir
}

const insertGame = async (recordId = 1, title = 'Test Game') => {
  return new Promise((resolve) => {
    dbIndex.db.run(
      `INSERT OR REPLACE INTO games (record_id, title, creator, engine) VALUES (?, ?, ?, ?)`,
      [recordId, title, 'TestCreator', 'TestEngine'],
      (err) => resolve(err ? null : recordId),
    )
  })
}

const getDbAll = (sql, params = []) => new Promise((resolve, reject) => {
  dbIndex.db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows || []))
})

const getDbGet = (sql, params = []) => new Promise((resolve, reject) => {
  dbIndex.db.get(sql, params, (err, row) => err ? reject(err) : resolve(row || null))
})

describe('deleteGameCompletely purges all tables', () => {
  it('moves the title and its identity into Wishlist in the same transaction', async () => {
    const dataDir = await openFreshDatabase()
    await insertGame(1, 'Move Me')
    await getDbGet('INSERT INTO f95_zone_mappings (record_id, f95_id) VALUES (1, 42)')

    expect(await deleteGameCompletely(1, dataDir, false, { moveToWishlist: true })).toMatchObject({ success: true })
    expect(await getDbGet('SELECT * FROM games WHERE record_id = 1')).toBeNull()
    expect(await getDbGet('SELECT title, creator, f95_id FROM wishlist_entries')).toEqual({ title: 'Move Me', creator: 'TestCreator', f95_id: 42 })
  })

  it('keeps the Library record if the Wishlist write fails', async () => {
    const dataDir = await openFreshDatabase()
    await insertGame(1, 'Keep Me')
    await getDbGet("CREATE TRIGGER reject_wishlist BEFORE INSERT ON wishlist_entries BEGIN SELECT RAISE(ABORT, 'fixture rejected Wishlist write'); END")

    expect(await deleteGameCompletely(1, dataDir, false, { moveToWishlist: true })).toMatchObject({ success: false })
    expect(await getDbGet('SELECT title FROM games WHERE record_id = 1')).toEqual({ title: 'Keep Me' })
  })

  it('removes untracked downloaded art for the deleted title only', async () => {
    const dataDir = await openFreshDatabase()
    await insertGame(1)
    await insertGame(2, 'Game B')

    const images = path.join(dataDir, 'data', 'images')
    const deleted = path.join(images, '1')
    const kept = path.join(images, '2')
    for (const dir of [deleted, kept]) {
      fs.mkdirSync(dir, { recursive: true })
      for (const file of ['banner_f95_mc.webp', 'preview_f95_001_pr.webp']) {
        fs.writeFileSync(path.join(dir, file), 'cache')
      }
    }
    fs.writeFileSync(path.join(deleted, 'notes.txt'), 'keep')

    expect(await deleteGameCompletely(1, dataDir, false)).toMatchObject({ success: true })
    expect(fs.readdirSync(deleted)).toEqual(['notes.txt'])
    expect(fs.readdirSync(kept).sort()).toEqual(['banner_f95_mc.webp', 'preview_f95_001_pr.webp'])
    expect(await getDbGet('SELECT * FROM games WHERE record_id = 1')).toBeNull()
  })

  it('audits image folders by library ID and preserves valid image references during repair', async () => {
    const dataDir = await openFreshDatabase()
    await insertGame(1)
    const assetBase = fs.mkdtempSync(path.join(dataDir, 'assets-'))
    const imagesDir = path.join(assetBase, 'data', 'images')
    for (const id of ['1', '45', '60']) {
      fs.mkdirSync(path.join(imagesDir, id), { recursive: true })
    }
    const name = 'banner_f95_mc.webp'
    for (const id of ['1', '45']) {
      fs.writeFileSync(path.join(imagesDir, id, name), 'art')
    }
    fs.writeFileSync(path.join(imagesDir, '1', 'preview_f95_001_pr.webp'), 'art')
    await new Promise((resolve, reject) => {
      dbIndex.db.run('INSERT INTO banners (record_id, path, type) VALUES (1, ?, ?)',
        ['data/images/1/' + name, 'small'], err => err ? reject(err) : resolve())
    })
    await new Promise((resolve, reject) => {
      dbIndex.db.run('INSERT INTO previews (record_id, path) VALUES (1, ?)',
        ['data/images/1/missing.webp'], err => err ? reject(err) : resolve())
    })

    const ctx = { imagesDir, getAssetBasePath: () => assetBase }
    const { sections } = await runClientAudit(ctx)
    const media = sections.find(section => section.id === 'media')
    const cache = sections.find(section => section.id === 'imageCache')
    expect(cache.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Image files for deleted games', count: 1 }),
      expect.objectContaining({ label: 'Empty image folders for deleted games', count: 1 }),
    ]))
    expect(media.findings).toEqual([
      expect.objectContaining({ label: 'Preview references with no file on disk', count: 1 }),
    ])
    expect(media.count).toBe(1)

    await repairClientAuditSection('media', ctx)
    expect(await getDbAll('SELECT path FROM banners')).toHaveLength(1)
    expect(await getDbAll('SELECT path FROM previews')).toHaveLength(0)
    expect(fs.existsSync(path.join(imagesDir, '45', name))).toBe(true)
  })

  it('synchronizes Browse install flags while retaining Library state', async () => {
    const dataDir = await openFreshDatabase()
    await insertGame(1)
    await insertGame(2, 'Game B')
    const installedDir = fs.mkdtempSync(path.join(dataDir, 'installed-'))
    const missingDir = path.join(dataDir, 'missing')
    for (const [id, dir, flag] of [[1, missingDir, 1], [2, installedDir, 0]]) {
      await new Promise((resolve, reject) => {
        dbIndex.db.run("INSERT INTO versions (record_id, version, game_path) VALUES (?, '1', ?)",
          [id, dir], err => err ? reject(err) : resolve())
      })
      await new Promise((resolve, reject) => {
        dbIndex.db.run("INSERT INTO catalog_index (catalog_key, record_id, source, local_record_id, is_installed) VALUES (?, ?, 'atlas', ?, ?)",
          ['atlas:' + id, 'catalog:' + id, id, flag], err => err ? reject(err) : resolve())
      })
    }
    await new Promise((resolve, reject) => {
      dbIndex.db.run("UPDATE games SET playstate = 'finished' WHERE record_id = 1", err => err ? reject(err) : resolve())
    })

    const report = await runClientAudit()
    expect(report.sections.find(section => section.id === 'browseInstall')).toMatchObject({ count: 2, repairable: true })
    await repairClientAuditSection('browseInstall')
    expect(await getDbAll('SELECT local_record_id, is_installed FROM catalog_index ORDER BY local_record_id')).toEqual([
      { local_record_id: 1, is_installed: 0 }, { local_record_id: 2, is_installed: 1 },
    ])
    expect(await getDbGet('SELECT playstate FROM games WHERE record_id = 1')).toEqual({ playstate: 'finished' })
    expect(await getDbGet('SELECT game_path FROM versions WHERE record_id = 1')).toEqual({ game_path: missingDir })

    for (const id of [1, 2]) {
      await new Promise((resolve, reject) => {
        dbIndex.db.run('INSERT INTO atlas_data (atlas_id, title) VALUES (?, ?)',
          [id, 'Catalog ' + id], err => err ? reject(err) : resolve())
      })
      await new Promise((resolve, reject) => {
        dbIndex.db.run('INSERT INTO atlas_mappings (record_id, atlas_id) VALUES (?, ?)',
          [id, id], err => err ? reject(err) : resolve())
      })
    }
    const { rebuildCatalogIndex, markCatalogIndexStale } = require('../electron/db/catalogIndex.js')
    const { getCatalogGames } = require('../electron/db/versions.js')
    await rebuildCatalogIndex()
    const options = { filters: { installState: 'uninstalled' }, includeTotal: true }
    for (const expected of ['indexed', 'fallback']) {
      if (expected === 'fallback') await markCatalogIndexStale('test the legacy catalog query')
      const browse = await getCatalogGames(dataDir, false, options)
      expect(browse.total).toBe(1)
      expect(browse.games).toMatchObject([{ local_record_id: 1, hasInstalledVersion: false }])
    }
  })

  it('reports staged deletion leftovers and identifies save files', async () => {
    const dataDir = await openFreshDatabase()
    const library = fs.mkdtempSync(path.join(dataDir, 'library-'))
    const staged = path.join(library, 'Creator', 'Title', '.__atlas_trash__v1.abcd')
    fs.mkdirSync(staged, { recursive: true })
    const save = path.join(staged, 'slot1.sav')
    fs.writeFileSync(save, 'saved game')
    fs.writeFileSync(path.join(staged, 'game.exe'), 'game')
    const report = await runClientAudit({ appConfig: { Library: { gameFolder: library } } })
    const finding = report.sections.find(section => section.id === 'files').findings
      .find(entry => entry.label === 'Folders left by incomplete deletions')
    expect(finding).toMatchObject({ count: 1 })
    expect(finding.samples[0]).toContain(staged)
    expect(finding.samples[0]).toContain('slot1.sav')
    expect(fs.existsSync(save)).toBe(true)
  })

  it('cleans only reviewed cache entries and rechecks Library IDs after confirmation', async () => {
    const dataDir = await openFreshDatabase()
    const imagesDir = path.join(dataDir, 'cache')
    const banner = 'banner_f95_mc.webp'
    for (const id of ['45', '47', '48', '60']) fs.mkdirSync(path.join(imagesDir, id), { recursive: true })
    for (const id of ['45', '47', '48']) fs.writeFileSync(path.join(imagesDir, id, banner), 'cached art')
    const ctx = { imagesDir }
    const report = await runClientAudit(ctx)
    const cache = report.sections.find(section => section.id === 'imageCache')
    expect(cache.willChange.join(' ')).toContain('ID 45')
    expect(cache.willChange.join(' ')).toContain('10 B')

    await expect(repairClientAuditSection('imageCache', { imagesDir })).rejects.toThrow('review the cache')
    await insertGame(45, 'Reused ID')
    fs.writeFileSync(path.join(imagesDir, '47', 'preview_f95_002_pr.webp'), 'new image')
    fs.writeFileSync(path.join(imagesDir, '48', banner), 'replacement art')
    await repairClientAuditSection('imageCache', ctx)

    expect(fs.existsSync(path.join(imagesDir, '45', banner))).toBe(true)
    expect(fs.existsSync(path.join(imagesDir, '47', banner))).toBe(false)
    expect(fs.existsSync(path.join(imagesDir, '47', 'preview_f95_002_pr.webp'))).toBe(true)
    expect(fs.existsSync(path.join(imagesDir, '48', banner))).toBe(true)
    expect(fs.existsSync(path.join(imagesDir, '60'))).toBe(false)
  })

  it('removes rows from the five previously-missed tables', async () => {
    const dataDir = await openFreshDatabase()
    await insertGame(1)

    // Seed rows in the five missed tables.
    await new Promise((resolve) => {
      dbIndex.db.serialize(() => {
        dbIndex.db.run(`INSERT INTO downloads (record_id, title, state) VALUES (?, ?, ?)`, [1, 'dl', 'done'], () => {})
        dbIndex.db.run(`INSERT INTO collection_games (collection_id, record_id) VALUES (?, ?)`, [1, 1], () => {})
        dbIndex.db.run(`INSERT INTO preview_sort (record_id, identifier, position) VALUES (?, ?, ?)`, [1, 'x', 0], () => {})
        dbIndex.db.run(`INSERT INTO gog_mappings (record_id, gog_id) VALUES (?, ?)`, [1, 12345], () => {})
        dbIndex.db.run(`INSERT INTO media_source_cache (record_id, original_url) VALUES (?, ?)`, [1, 'https://example.com/meta'], () => {})
        resolve()
      })
    })

    // Also seed versions and banners to confirm existing cleanup still works.
    await new Promise((resolve) => {
      dbIndex.db.serialize(() => {
        dbIndex.db.run(`INSERT INTO versions (record_id, version, game_path) VALUES (?, ?, ?)`, [1, '1.0', 'C:\\game'], () => {})
        dbIndex.db.run(`INSERT INTO banners (record_id, path, type) VALUES (?, ?, ?)`, [1, 'data/images/1/banner.webp', 0], () => {})
        resolve()
      })
    })

    await deleteGameCompletely(1, dataDir, false)

    // The five missed tables must be clean.
    expect(await getDbAll('SELECT * FROM downloads WHERE record_id = 1')).toHaveLength(0)
    expect(await getDbAll('SELECT * FROM collection_games WHERE record_id = 1')).toHaveLength(0)
    expect(await getDbAll('SELECT * FROM preview_sort WHERE record_id = 1')).toHaveLength(0)
    expect(await getDbGet('SELECT * FROM gog_mappings WHERE record_id = 1')).toBeNull()
    expect(await getDbAll('SELECT * FROM media_source_cache WHERE record_id = 1')).toHaveLength(0)

    // versions and banners must still be cleaned (existing behaviour).
    expect(await getDbAll('SELECT * FROM versions WHERE record_id = 1')).toHaveLength(0)
    expect(await getDbAll('SELECT * FROM banners WHERE record_id = 1')).toHaveLength(0)

    // The game record itself must be gone.
    expect(await getDbGet('SELECT * FROM games WHERE record_id = 1')).toBeNull()
  })

  it('audit detects and repairs orphaned rows in preview_sort, media_source_cache, downloads, collection_games', async () => {
    const dataDir = await openFreshDatabase()
    // Seed orphan rows (record_id = 999, no games row).
    await new Promise((resolve) => {
      dbIndex.db.serialize(() => {
        dbIndex.db.run(`INSERT INTO preview_sort (record_id, identifier, position) VALUES (999, 'x', 0)`, () => {})
        dbIndex.db.run(`INSERT INTO media_source_cache (record_id, original_url) VALUES (999, 'https://example.com')`, () => {})
        dbIndex.db.run(`INSERT INTO downloads (record_id, title, state) VALUES (999, 'dl', 'done')`, () => {})
        dbIndex.db.run(`INSERT INTO collection_games (collection_id, record_id) VALUES (1, 999)`, () => {})
        resolve()
      })
    })

    const result = await runClientAudit()
    const dbSection = result.sections.find((s) => s.id === 'database')
    expect(dbSection).toBeDefined()

    const titles = dbSection.findings.map((f) => f.label)
    expect(titles).toContain('Orphaned rows in preview_sort')
    expect(titles).toContain('Orphaned rows in media_source_cache')
    expect(titles).toContain('Orphaned rows in downloads')
    expect(titles).toContain('Orphaned rows in collection_games')

    for (const f of dbSection.findings) {
      if (['preview_sort', 'media_source_cache', 'downloads', 'collection_games'].includes(
        f.label.replace('Orphaned rows in ', ''))) {
        expect(f.count).toBeGreaterThan(0)
      }
    }

    // Repair — delete the orphans.
    await repairClientAuditSection('database')

    for (const table of ['preview_sort', 'media_source_cache', 'downloads', 'collection_games']) {
      const rows = await getDbAll(`SELECT * FROM ${table} WHERE record_id = 999`)
      expect(rows).toHaveLength(0)
    }
  })

  it('catalog_index stale reference is cleared, and a second game survives', async () => {
    const dataDir = await openFreshDatabase()
    await insertGame(1)
    // Distinct title: games has UNIQUE (title, creator, engine), so a second
    // insert with the same values would REPLACE the first row.
    await insertGame(2, 'Game B')

    // Seed two catalog_index rows.
    await new Promise((resolve) => {
      dbIndex.db.serialize(() => {
        dbIndex.db.run(`INSERT INTO catalog_index (catalog_key, record_id, source, local_record_id, is_installed, title) VALUES ('atlas:1', 'catalog:1', 'atlas', 1, 1, 'Game A')`, () => {})
        dbIndex.db.run(`INSERT INTO catalog_index (catalog_key, record_id, source, local_record_id, is_installed, title) VALUES ('atlas:2', 'catalog:2', 'atlas', 2, 1, 'Game B')`, () => {})
        resolve()
      })
    })

    await deleteGameCompletely(1, dataDir, false)

    // The deleted game's catalog_index row must be cleared.
    const row1 = await getDbGet("SELECT local_record_id, is_installed FROM catalog_index WHERE catalog_key = 'atlas:1'")
    expect(row1.local_record_id).toBeNull()
    expect(row1.is_installed).toBe(0)

    // The second game's row must be UNCHANGED.
    const row2 = await getDbGet("SELECT local_record_id, is_installed FROM catalog_index WHERE catalog_key = 'atlas:2'")
    expect(row2.local_record_id).toBe(2)
    expect(row2.is_installed).toBe(1)
  })

  it('audit detects and repairs orphaned gog_mappings rows', async () => {
    const dataDir = await openFreshDatabase()

    // Seed an orphan: record_id 999 has no games row.
    await new Promise((resolve) => {
      dbIndex.db.run(`INSERT INTO gog_mappings (record_id, gog_id) VALUES (999, 12345)`, () => { resolve() })
    })

    const result = await runClientAudit()
    const dbSection = result.sections.find((s) => s.id === 'database')
    expect(dbSection).toBeDefined()

    const orphans = dbSection.findings.filter((f) => f.label === 'Orphaned rows in gog_mappings')
    expect(orphans.length).toBeGreaterThan(0)
    expect(orphans[0].count).toBeGreaterThan(0)

    // Repair — delete the orphans.
    await repairClientAuditSection('database')

    const rows = await getDbAll("SELECT * FROM gog_mappings WHERE record_id = 999")
    expect(rows).toHaveLength(0)
  })
})


describe('title artwork folder cleanup and stable record IDs (#424)', () => {
  async function fixture() {
    const base = freshDataDir()
    const dataDir = path.join(base, 'data')
    const images = path.join(dataDir, 'images')
    fs.mkdirSync(path.join(images, '40'), { recursive: true })
    fs.writeFileSync(path.join(images, '40', 'old.webp'), 'archived artwork')
    dbIndex.initializeDatabase(dataDir)
    return { base, images }
  }
  const add = title => addGame({ title, creator: 'TestCreator', engine: 'TestEngine' })
  const run = (sql, params) => new Promise((resolve, reject) =>
    dbIndex.db.run(sql, params, err => err ? reject(err) : resolve()))

  it('reserves existing orphan folders and never reuses even a fully deleted highest ID', async () => {
    const { base, images } = await fixture()
    const id = await add('Actual title')
    expect(id).toBe(41)
    const folder = path.join(images, String(id))
    fs.mkdirSync(folder)
    fs.writeFileSync(path.join(folder, 'tracked.webp'), 'tracked')
    fs.writeFileSync(path.join(folder, 'leftover.webp'), 'leftover')
    await run('INSERT INTO banners(record_id,path,type) VALUES (?,?,?)', [id, `data/images/${id}/tracked.webp`, 'large'])
    expect((await deleteGameCompletely(id, base, false)).success).toBe(true)
    expect(fs.existsSync(path.join(folder, 'tracked.webp'))).toBe(false)
    expect(fs.existsSync(path.join(folder, 'leftover.webp'))).toBe(true)
    expect(await add('New title')).toBe(42)
    expect(fs.existsSync(path.join(images, '40', 'old.webp'))).toBe(true)
    expect(fs.existsSync(path.join(images, '42'))).toBe(false)
  })

  it('removes the whole title artwork folder only when opted in and still never reuses the ID', async () => {
    const { base, images } = await fixture()
    const id = await add('Delete with artwork')
    const folder = path.join(images, String(id))
    fs.mkdirSync(path.join(folder, 'nested'), { recursive: true })
    fs.writeFileSync(path.join(folder, 'custom.png'), 'custom')
    fs.writeFileSync(path.join(folder, 'nested', 'leftover.webp'), 'untracked')
    const result = await deleteGameCompletely(id, base, false, { deleteArtworkFolder: true })
    expect(result).toEqual({ success: true })
    expect(fs.existsSync(folder)).toBe(false)
    // Restart with no games left, and no folder for the removed title.
    await new Promise((resolve, reject) => dbIndex.db.close(err => err ? reject(err) : resolve()))
    dbIndex.initializeDatabase(path.join(base, 'data'))
    expect(await add('After delete and restart')).toBeGreaterThan(id)
    expect(fs.existsSync(path.join(images, '40', 'old.webp'))).toBe(true)
  })

  it('retains the entire artwork directory when another title still references a file in it', async () => {
    const { base, images } = await fixture()
    const id = await add('Shared artwork source')
    const other = await add('Shared artwork recipient')
    const folder = path.join(images, String(id))
    fs.mkdirSync(folder)
    const file = path.join(folder, 'shared.webp')
    fs.writeFileSync(file, 'shared')
    await run('INSERT INTO banners(record_id,path,type) VALUES (?,?,?)', [id, `data/images/${id}/shared.webp`, 'large'])
    await run('INSERT INTO banners(record_id,path,type) VALUES (?,?,?)', [other, file, 'large'])
    const result = await deleteGameCompletely(id, base, false, { deleteArtworkFolder: true })
    expect(result.success).toBe(true)
    expect(result.warnings.join(' ')).toContain('Another title still references')
    expect(fs.readFileSync(file, 'utf8')).toBe('shared')
    expect(await getDbGet('SELECT * FROM games WHERE record_id = ?', [other])).not.toBeNull()
  })

  it.skipIf(process.platform === 'win32')('retains linked directories rather than recursively touching their target', async () => {
    const { base, images } = await fixture()
    const id = await add('Link title')
    const folder = path.join(images, String(id))
    const external = path.join(base, 'untouched')
    fs.mkdirSync(folder)
    fs.mkdirSync(external)
    fs.writeFileSync(path.join(external, 'keep.txt'), 'keep')
    fs.symlinkSync(external, path.join(folder, 'linked'), 'dir')
    const result = await deleteGameCompletely(id, base, false, { deleteArtworkFolder: true })
    expect(result.success).toBe(true)
    expect(result.warnings.join(' ')).toContain('linked or special')
    expect(fs.readFileSync(path.join(external, 'keep.txt'), 'utf8')).toBe('keep')
  })
})
