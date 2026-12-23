'use strict'

// ── Full client check ────────────────────────────────────────────────────────
//
// A sectioned health check for the whole client, built for the case where an
// install has been carried forward across many versions and has accumulated
// stale config keys, orphaned database rows, dead file references and a
// fragmented database file.
//
// Design rules, because this touches the user's own data:
//
//   * runClientAudit() is STRICTLY READ-ONLY. It opens no transaction and issues
//     no writes. It is always safe to run, at any time, and reports what it
//     found plus exactly what a repair would change.
//   * Repairs are per-section and explicit. Nothing is applied without the user
//     naming that section, and each section declares `willChange` up front so
//     the confirmation can state the effect in plain terms rather than "fix?".
//   * A repair never deletes a user's own content. Orphan sweeps remove rows
//     whose parent record is already gone; the file checks only ever clear a
//     dangling REFERENCE, never a file on disk. Anything ambiguous is reported
//     and left alone.
//   * Every section is independent. One failing check reports its own error and
//     the rest still run.

const fs = require('fs')
const path = require('path')
const { fileURLToPath } = require('url')
const dbModule = require('./index')
const getDb = () => dbModule.db
const { withWriteLock, withTransaction } = require('./writeLock')
const { STAGING_PREFIX } = require('../deleteUtils')

// Keep the reviewed file list in the main process and bind it to the window.
const cacheReviews = new WeakMap()

const dbAll = (sql, params = []) =>
  new Promise((resolve, reject) => {
    getDb().all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])))
  })

const dbGet = (sql, params = []) =>
  new Promise((resolve, reject) => {
    getDb().get(sql, params, (err, row) => (err ? reject(err) : resolve(row)))
  })

const dbRun = (sql, params = []) =>
  new Promise((resolve, reject) => {
    getDb().run(sql, params, function (err) {
      if (err) reject(err)
      else resolve(this)
    })
  })

const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve))

// Child tables keyed on record_id. A row here whose record_id is not in `games`
// is unreachable: record_id is an INTEGER PRIMARY KEY without AUTOINCREMENT, so
// SQLite reuses ids, and a leftover child can bleed into a later game that
// happens to reuse its id.
const RECORD_CHILD_TABLES = [
  'preview_sort', 'media_source_cache', 'downloads', 'collection_games',
  'versions', 'atlas_mappings', 'tag_mappings', 'game_metadata_overrides',
  'previews', 'banners', 'media_assets', 'f95_zone_mappings',
  'lewdcorner_mappings', 'steam_mappings', 'gog_mappings', 'game_personal_ratings',
]

const section = (id, label, description) => ({
  id, label, description,
  status: 'ok',
  findings: [],
  count: 0,
  repairable: false,
  repairLabel: null,
  willChange: [],
  error: null,
})

const addFinding = (target, label, count, detail = null, samples = null) => {
  if (!count) return
  target.findings.push({ label, count, detail, samples: samples || null })
  target.count += count
  target.status = 'issues'
}

const tableExists = async (name) => {
  const row = await dbGet(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`, [name])
  return Boolean(row)
}

// ── 1. configuration ─────────────────────────────────────────────────────────

const auditConfig = async (ctx) => {
  const result = section('config', 'Configuration',
    'Checks config.ini for settings left behind by older versions of Atlas.')
  try {
    const report = ctx?.configSanitizeReport || null
    const { CONFIG_VERSION } = require('../config/configSchema')

    if (!report || !report.ran) {
      result.findings.push({
        label: 'Configuration was not checked this launch', count: 0,
        detail: 'The startup check did not run. Restart Atlas to run it.', samples: null,
      })
      return result
    }

    // The prune already happened at startup (with a .bak). This section reports
    // it rather than offering to redo it, because there is nothing left to do.
    if (report.removedKeys.length > 0) {
      result.findings.push({
        label: 'Stale settings removed at startup',
        count: report.removedKeys.length,
        detail: report.backupPath
          ? `Backed up to ${path.basename(report.backupPath)} before removal.`
          : 'Removed.',
        samples: report.removedKeys.map((k) => `[${k.section}] ${k.key}`),
      })
      result.status = 'issues'
      result.count += report.removedKeys.length
    }
    if (report.removedSections.length > 0) {
      result.findings.push({
        label: 'Obsolete sections removed at startup',
        count: report.removedSections.length,
        detail: 'These sections are no longer used by Atlas.',
        samples: report.removedSections.map((s) => `[${s.section}] (${s.keys} keys)`),
      })
      result.status = 'issues'
      result.count += report.removedSections.length
    }
    // Unrecognised keys: reported, never removed. The deprecation list can only
    // ever cover keys someone has confirmed dead, so this is how anything else
    // becomes visible rather than silently accumulating.
    if (report.unknownKeys?.length > 0) {
      result.findings.push({
        label: 'Settings this version does not recognise',
        count: report.unknownKeys.length,
        detail: 'Left in place, not removed — an unrecognised key may belong to a ' +
                'newer build. Report these if you think they are obsolete and they ' +
                'can be added to the removal list.',
        samples: report.unknownKeys.map(
          (k) => `[${k.section}] ${k.key}${k.bytes > 120 ? ` (${k.bytes} bytes)` : ` = ${k.preview}`}`),
      })
      result.status = 'issues'
      result.count += report.unknownKeys.length
    }
    if (report.unknownSections?.length > 0) {
      result.findings.push({
        label: 'Config sections this version does not recognise',
        count: report.unknownSections.length,
        detail: 'Left in place.',
        samples: report.unknownSections.map((x) => `[${x.section}] (${x.keys} keys)`),
      })
      result.status = 'issues'
      result.count += report.unknownSections.length
    }

    // Banner layout relocation, reported so the size reduction is visible.
    const banner = ctx?.bannerLayoutMigrationReport
    if (banner?.migrated) {
      result.findings.push({
        label: 'Banner layout moved out of config.ini',
        count: 0,
        detail: `${banner.bytesMoved.toLocaleString()} bytes moved to ` +
                'templates/banner-layout-active.json. config.ini now holds only the ' +
                'layout name, the same way themes work.',
        samples: null,
      })
    } else if (banner?.ran && banner?.error) {
      result.findings.push({
        label: 'Banner layout could not be moved out of config.ini',
        count: 1,
        detail: `${banner.error} The layout is untouched and Atlas will retry on the next launch.`,
        samples: null,
      })
      result.status = 'issues'
      result.count += 1
    }

    if (report.error) {
      result.status = 'error'
      result.error = report.error
    }
    if (result.count === 0 && !report.error) {
      result.findings.push({
        label: `Configuration is current (version ${report.configVersionAfter ?? CONFIG_VERSION})`,
        count: 0, detail: null, samples: null,
      })
    }
  } catch (err) {
    result.status = 'error'
    result.error = err.message
  }
  return result
}

// ── 2. browse index ──────────────────────────────────────────────────────────

const auditBrowseIndex = async () => {
  const result = section('browseIndex', 'Browse mode',
    'Verifies the Browse catalog index exists, matches this version of Atlas, and covers the whole catalog.')
  try {
    const { getCatalogIndexStatus } = require('./catalogIndex')
    const status = await getCatalogIndexStatus()

    if (!status.ready) {
      addFinding(result, 'Browse index needs rebuilding', 1,
        status.version !== status.expectedVersion
          ? `Index format is version ${status.version}, this build expects ${status.expectedVersion}.`
          : status.staleReason
            ? `Marked out of date: ${status.staleReason}`
            : 'The index has not been built yet.')
    } else {
      // A ready index can still under-cover the catalog if a sync landed rows
      // that the incremental refresh missed.
      const drift = Math.abs((status.sourceCount || 0) - (status.rowCount || 0))
      const tolerance = Math.max(50, Math.round((status.sourceCount || 0) * 0.02))
      if (status.sourceCount > 0 && drift > tolerance) {
        addFinding(result, 'Browse index does not cover the whole catalog', drift,
          `${(status.rowCount || 0).toLocaleString()} entries indexed against ` +
          `${(status.sourceCount || 0).toLocaleString()} in the catalog. ` +
          'Browse may be missing titles or sorting them wrongly.')
      } else {
        result.findings.push({
          label: `${(status.rowCount || 0).toLocaleString()} catalog entries indexed`,
          count: 0, detail: null, samples: null,
        })
      }
    }

    if (await tableExists('atlas_external_steam')) {
      const links = await dbGet(`SELECT COUNT(*) AS c FROM atlas_external_steam`)
      const withIds = await dbGet(
        `SELECT COUNT(*) AS c FROM atlas_data
          WHERE external_ids IS NOT NULL AND external_ids != '' AND external_ids LIKE '%steam%'`)
      if ((withIds?.c || 0) > 0 && (links?.c || 0) === 0) {
        addFinding(result, 'Steam links have not been resolved', withIds.c,
          'Steam titles grouped under a catalog entry may appear twice in Browse ' +
          'until the index is rebuilt.')
      }
    }

    if (result.status === 'issues') {
      result.repairable = true
      result.repairLabel = 'Rebuild browse index'
      result.willChange = [
        'Rebuild the Browse catalog index from your existing catalog data.',
        'Re-resolve Steam links from catalog metadata.',
        'Your library, metadata, images and settings are not modified.',
      ]
    }
  } catch (err) {
    result.status = 'error'
    result.error = err.message
  }
  return result
}

// The catalog's local link preserves title metadata and play history even
// when the projection's install flag needs to change.
const browseInstallDrift = async () => {
  if (!(await tableExists('catalog_index'))) return []
  const rows = await dbAll(`SELECT DISTINCT ci.local_record_id AS id, ci.is_installed AS flag,
      COALESCE(g.title, ci.title) AS title
    FROM catalog_index ci LEFT JOIN games g ON g.record_id = ci.local_record_id
    WHERE ci.local_record_id IS NOT NULL OR ci.is_installed != 0`)
  const { getInstalledCatalogRecords } = require('./catalogIndex')
  const installed = await getInstalledCatalogRecords([...new Set(rows.map(row => row.id).filter(id => id != null))])
  return rows.filter(row => row.flag !== Number(installed.has(row.id)))
    .map(row => ({ ...row, actual: Number(installed.has(row.id)) }))
}

const auditBrowseInstall = async () => {
  const result = section('browseInstall', 'Browse install status',
    'Compares Browse install flags with the build paths used by the Library.')
  const drift = await browseInstallDrift()
  const titles = [...new Set(drift.map(row => row.id ?? row.title))]
  addFinding(result, 'Browse titles with the wrong install status', titles.length,
    'The Installed and Uninstalled filters can return the wrong titles.',
    [...new Set(drift.map(row => row.title || `ID ${row.id}`))].slice(0, 10))
  if (drift.length) {
    result.repairable = true
    result.repairLabel = 'Sync Browse install status'
    result.willChange = [
      `Recheck build paths and correct the install flags for ${titles.length} affected title(s).`,
      'Keep Library titles, play history and recorded build paths.',
    ]
  }
  return result
}

// ── 3. database integrity ────────────────────────────────────────────────────

const auditDatabaseIntegrity = async () => {
  const result = section('database', 'Database integrity',
    'Looks for rows left behind by deleted games and for links pointing at catalog entries that no longer exist.')
  try {
    const integrity = await dbGet(`PRAGMA quick_check`)
    const verdict = integrity ? Object.values(integrity)[0] : 'ok'
    if (verdict && String(verdict).toLowerCase() !== 'ok') {
      result.status = 'error'
      result.error = `SQLite reports database corruption: ${verdict}. ` +
        'Do not run repairs; restore a backup of data.db instead.'
      return result
    }

    for (const table of RECORD_CHILD_TABLES) {
      if (!(await tableExists(table))) continue
      const row = await dbGet(
        `SELECT COUNT(*) AS c FROM ${table}
          WHERE record_id IS NOT NULL
            AND record_id NOT IN (SELECT record_id FROM games)`)
      addFinding(result, `Orphaned rows in ${table}`, row?.c || 0,
        'Left behind by a deleted game. Because record ids can be reused, these ' +
        'can attach themselves to an unrelated game later.')
      await yieldToLoop()
    }

    const badAtlas = await dbGet(
      `SELECT COUNT(*) AS c FROM atlas_mappings am
        LEFT JOIN atlas_data ad ON ad.atlas_id = am.atlas_id
        WHERE ad.atlas_id IS NULL`)
    addFinding(result, 'Games mapped to a missing catalog entry', badAtlas?.c || 0,
      'The catalog entry was pruned by an older sync, so these games silently ' +
      'stopped receiving metadata updates. Remap them from the Database Audit above.')

    const dupVersions = await dbGet(
      `SELECT COUNT(*) AS c FROM (
         SELECT record_id, version, COUNT(*) AS n FROM versions
          WHERE version IS NOT NULL AND version != ''
          GROUP BY record_id, version HAVING n > 1)`)
    addFinding(result, 'Duplicate version rows', dupVersions?.c || 0,
      'The same version recorded more than once for one game. Reported only — ' +
      'which copy to keep depends on its install path, so this is not auto-repaired.')

    if (await tableExists('game_metadata_overrides')) {
      const emptyOverrides = await dbGet(
        `SELECT COUNT(*) AS c FROM game_metadata_overrides gmo
          WHERE NOT EXISTS (SELECT 1 FROM games g WHERE g.record_id = gmo.record_id)`)
      addFinding(result, 'Custom metadata for deleted games', emptyOverrides?.c || 0,
        'Edits kept for games that no longer exist.')
    }

    const orphanCount = result.findings
      .filter((f) => f.label.startsWith('Orphaned rows') || f.label.startsWith('Custom metadata for deleted'))
      .reduce((sum, f) => sum + f.count, 0)
    if (orphanCount > 0) {
      result.repairable = true
      result.repairLabel = 'Remove orphaned rows'
      result.willChange = [
        `Delete ${orphanCount.toLocaleString()} row(s) whose game no longer exists.`,
        'Only rows with no matching game are removed; nothing you can still see in your library is touched.',
        'Games mapped to a missing catalog entry are NOT deleted — use Run Database Audit to remap those.',
        'Duplicate version rows are reported only and left alone.',
      ]
    }
  } catch (err) {
    result.status = 'error'
    result.error = err.message
  }
  return result
}

// ── 4. library files ─────────────────────────────────────────────────────────

// Staged deletions may be nested below a creator or a game. Descend through
// real directories only and keep save examples alongside the leftover path.
async function findStagedGameFolders(root) {
  if (!root || !fs.existsSync(root)) return []
  const staged = []
  const pending = [{ dir: path.resolve(root), item: null }]
  while (pending.length) {
    const { dir, item } = pending.pop()
    let entries
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }) }
    catch (err) {
      if (!['ENOENT', 'EPERM', 'EACCES'].includes(err.code)) throw err
      if (item) item.incomplete = true
      continue
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        let owner = item
        if (!owner && entry.name.startsWith(STAGING_PREFIX)) {
          owner = { path: full, bytes: 0, files: 0, saves: [], incomplete: false }
          staged.push(owner)
        }
        pending.push({ dir: full, item: owner })
      } else if (item && entry.isFile()) {
        try {
          const stat = await fs.promises.lstat(full)
          if (!stat.isFile()) continue
          item.bytes += stat.size
          item.files += 1
          if (item.saves.length < 5 && /\.(sav|save|rpgsave|rvdata2?|rmmzsave|rpgmvp\.save|lsd)$/i.test(entry.name)) {
            item.saves.push(path.relative(item.path, full))
          }
        } catch (err) {
          if (!['ENOENT', 'EPERM', 'EACCES'].includes(err.code)) throw err
          item.incomplete = true
        }
      }
    }
  }
  return staged
}

const auditLibraryFiles = async (ctx) => {
  const result = section('files', 'Library files',
    'Checks that installed versions still point at folders and launchers that exist on disk.')
  try {
    const rows = await dbAll(
      `SELECT v.rowid AS rowid, v.record_id, v.version, v.game_path, v.exec_path, g.title
         FROM versions v LEFT JOIN games g ON g.record_id = v.record_id
        WHERE v.game_path IS NOT NULL AND v.game_path != ''`)

    const missingPaths = []
    const missingExes = []
    let checked = 0
    for (const row of rows) {
      if (!fs.existsSync(row.game_path)) {
        missingPaths.push(`${row.title || `record ${row.record_id}`} - ${row.version || '(no version)'}`)
      } else if (row.exec_path && !fs.existsSync(row.exec_path)) {
        missingExes.push(`${row.title || `record ${row.record_id}`} - ${row.version || '(no version)'}`)
      }
      checked += 1
      // Yield periodically: existsSync is synchronous, and a large library would
      // otherwise block the main process for the whole sweep.
      if (checked % 200 === 0) await yieldToLoop()
    }

    addFinding(result, 'Installed versions whose folder is missing', missingPaths.length,
      'The folder recorded for these versions no longer exists — moved, renamed, ' +
      'or on a drive that is not connected. Reported only: if a drive is simply ' +
      'offline, clearing these would lose the paths.',
      missingPaths.slice(0, 10))

    addFinding(result, 'Versions whose launcher is missing', missingExes.length,
      'The folder exists but the recorded executable does not. Repair re-scans ' +
      'the folder for a launcher.',
      missingExes.slice(0, 10))

    const staging = await findStagedGameFolders(ctx?.appConfig?.Library?.gameFolder)
    addFinding(result, 'Folders left by incomplete deletions', staging.length,
      'These staging folders may still contain game files and saves. They are reported for manual review.',
      staging.slice(0, 10).map(item => {
        const saves = item.saves.length ? `. Save files: ${item.saves.join(', ')}` : ''
        const unread = item.incomplete ? '. Some contents could not be read' : ''
        return `${item.path} (${item.files} file(s), ${item.bytes.toLocaleString()} B)${saves}${unread}`
      }))

    if (result.count === 0) {
      result.findings.push({
        label: `All ${rows.length.toLocaleString()} installed version path(s) verified`,
        count: 0, detail: null, samples: null,
      })
    }
    if (missingExes.length > 0) {
      result.repairable = true
      result.repairLabel = 'Re-scan for missing launchers'
      result.willChange = [
        `Re-scan ${missingExes.length} version folder(s) for a valid launcher and update the recorded path.`,
        'No files are moved, renamed or deleted.',
        'Versions whose whole folder is missing are left untouched, in case the drive is simply offline.',
      ]
    }
  } catch (err) {
    result.status = 'error'
    result.error = err.message
  }
  return result
}

// ── 5. images and media ──────────────────────────────────────────────────────

// Downloaded art is stored relative to the asset base. Older image references
// may instead be relative to imagesDir, so keep both layouts readable.
function resolveAuditImagePath(value, ctx, imagesDir) {
  if (/^file:\/\//i.test(value)) {
    try { return fileURLToPath(value) } catch { return value }
  }
  if (path.isAbsolute(value) || !imagesDir) return value
  const normalized = value.replace(/\\/g, '/')
  if (normalized.startsWith('data/images/')) {
    const assetBase = ctx?.getAssetBasePath?.() || path.dirname(path.dirname(imagesDir))
    return path.join(assetBase, normalized)
  }
  return path.join(imagesDir, normalized)
}

const auditMedia = async (ctx) => {
  const result = section('media', 'Images and previews',
    'Verifies stored banner and preview paths and finds image cache folders for titles no longer in the Library.')
  try {
    const imagesDir = ctx?.imagesDir || (ctx?.dataDir ? path.join(ctx.dataDir, 'images') : null)

    let missingBanners = 0
    const missingBannerSamples = []
    if (await tableExists('banners')) {
      // Only locally-stored art can be verified; streamed art is a remote URL by
      // design and its absence is not a fault.
      const rows = await dbAll(
        `SELECT b.record_id, b.path, g.title FROM banners b
           LEFT JOIN games g ON g.record_id = b.record_id
          WHERE b.path IS NOT NULL AND b.path != ''
            AND b.path NOT LIKE 'http%'`)
      let n = 0
      for (const row of rows) {
        const full = resolveAuditImagePath(row.path, ctx, imagesDir)
        if (!fs.existsSync(full)) {
          missingBanners += 1
          if (missingBannerSamples.length < 10) {
            missingBannerSamples.push(row.title || `record ${row.record_id}`)
          }
        }
        if ((n += 1) % 200 === 0) await yieldToLoop()
      }
    }
    addFinding(result, 'Banner references with no file on disk', missingBanners,
      'The database points at a banner image that is not there. Repair clears the ' +
      'dead reference so Atlas falls back to streaming or re-downloading.',
      missingBannerSamples)

    let missingPreviews = 0
    let missingAssets = 0
    for (const table of ['previews', 'media_assets']) {
      if (!(await tableExists(table))) continue
      const rows = await dbAll(
        `SELECT path FROM ${table}
          WHERE path IS NOT NULL AND path != '' AND path NOT LIKE 'http%'`)
      let missing = 0
      let n = 0
      for (const row of rows) {
        const full = resolveAuditImagePath(row.path, ctx, imagesDir)
        if (!fs.existsSync(full)) missing += 1
        if ((n += 1) % 200 === 0) await yieldToLoop()
      }
      if (table === 'previews') missingPreviews = missing
      else missingAssets = missing
    }
    addFinding(result, 'Preview references with no file on disk', missingPreviews,
      'Repair clears these dead references.')
    addFinding(result, 'Media asset references with no file on disk', missingAssets,
      'Repair clears these dead references.')

    if (await tableExists('media_assets')) {
      const orphanRows = await dbGet(
        `SELECT COUNT(*) AS c FROM media_assets
          WHERE record_id IS NOT NULL
            AND record_id NOT IN (SELECT record_id FROM games)`)
      addFinding(result, 'Media rows for deleted games', orphanRows?.c || 0,
        'Image records kept for games that no longer exist.')
    }

    if (result.count === 0) {
      result.findings.push({ label: 'All image references resolve', count: 0, detail: null, samples: null })
    }

    const clearable = missingBanners + missingPreviews + missingAssets
    if (clearable > 0) {
      result.repairable = true
      result.repairLabel = 'Clear dead image references'
      result.willChange = [
        `Clear ${clearable.toLocaleString()} database reference(s) to image files that do not exist.`,
        'No image files are deleted — only references to files that are already gone.',
        'Affected games fall back to streaming or re-downloading their art.',
        'Unreferenced files on disk are left alone.',
      ]
    }
  } catch (err) {
    result.status = 'error'
    result.error = err.message
  }
  return result
}

// Shared paths can point into another ID's folder. A live reference takes
// priority over the folder name for both the preview and the deletion check.
async function activeCacheReferences(ctx, imagesDir) {
  const references = new Set()
  for (const table of ['banners', 'previews', 'media_assets']) {
    if (!(await tableExists(table))) continue
    const rows = await dbAll(`SELECT m.path FROM ${table} m JOIN games g ON g.record_id = m.record_id
      WHERE m.path IS NOT NULL AND m.path != '' AND m.path NOT LIKE 'http%'`)
    for (const { path: value } of rows) {
      const resolved = path.resolve(resolveAuditImagePath(value, ctx, imagesDir))
      references.add(process.platform === 'win32' ? resolved.toLowerCase() : resolved)
    }
  }
  return references
}

const lstatOrMissing = (file) => {
  // A missing entry may have been removed since the directory was enumerated.
  try { return fs.lstatSync(file) }
  catch (err) {
    if (err.code !== 'ENOENT') throw err
    return null
  }
}

const auditImageCache = async (ctx, owner) => {
  const result = section('imageCache', 'Image cache cleanup',
    'Finds leftover media in cache folders for IDs absent from the Library.')
  cacheReviews.delete(owner)
  const imagesDir = ctx?.imagesDir || (ctx?.dataDir ? path.join(ctx.dataDir, 'images') : null)
  if (!imagesDir || !lstatOrMissing(imagesDir)?.isDirectory()) return result

  const realRoot = await fs.promises.realpath(imagesDir)
  const activeIds = new Set((await dbAll('SELECT record_id FROM games')).map(row => String(row.record_id)))
  const references = await activeCacheReferences(ctx, imagesDir)
  const folders = []
  const entries = await fs.promises.readdir(realRoot, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^-?\d+$/.test(entry.name) || activeIds.has(entry.name)) continue
    const dir = path.join(realRoot, entry.name)
    const identity = lstatOrMissing(dir)
    if (!identity?.isDirectory()) continue
    const contents = await fs.promises.readdir(dir, { withFileTypes: true })
    const files = []
    for (const item of contents) {
      if (!item.isFile() || !/\.(webp|jpg|jpeg|png|gif|mp4|webm)$/i.test(item.name)) continue
      const full = path.resolve(imagesDir, entry.name, item.name)
      if (references.has(process.platform === 'win32' ? full.toLowerCase() : full)) continue
      const stat = lstatOrMissing(path.join(dir, item.name))
      if (stat?.isFile()) files.push({ name: item.name, stat })
    }
    if (files.length || contents.length === 0) folders.push({ id: entry.name, identity, files })
  }

  const fileCount = folders.reduce((sum, folder) => sum + folder.files.length, 0)
  const empty = folders.filter(folder => folder.files.length === 0)
  addFinding(result, 'Image files for deleted games', fileCount,
    'Review the affected IDs and sizes before deleting these cache files.')
  addFinding(result, 'Empty image folders for deleted games', empty.length,
    'These cache folders are empty and their title IDs are absent from the Library.',
    empty.map(folder => folder.id).slice(0, 10))
  if (folders.length) {
    cacheReviews.set(owner, { imagesDir, realRoot, folders })
    result.repairable = true
    result.repairLabel = 'Review cache cleanup'
    result.willChange = [
      'Delete the reviewed files and remove their folders if empty. IDs and files are rechecked at confirmation.',
      ...folders.map(({ id, files }) => {
        const bytes = files.reduce((sum, file) => sum + file.stat.size, 0)
        return `ID ${id} · ${files.length} file(s) · ${bytes.toLocaleString()} B`
      }),
    ]
  }
  return result
}

// ── 6. database maintenance ──────────────────────────────────────────────────

const auditMaintenance = async () => {
  const result = section('maintenance', 'Database maintenance',
    'Reports wasted space in the database file and whether the query planner has current statistics.')
  try {
    const pageCount = (await dbGet(`PRAGMA page_count`))?.page_count || 0
    const freelist = (await dbGet(`PRAGMA freelist_count`))?.freelist_count || 0
    const pageSize = (await dbGet(`PRAGMA page_size`))?.page_size || 4096
    const totalMb = (pageCount * pageSize) / 1024 / 1024
    const freeMb = (freelist * pageSize) / 1024 / 1024
    const pct = pageCount > 0 ? (freelist / pageCount) * 100 : 0

    if (pct >= 10) {
      addFinding(result, 'Reclaimable space in the database file', freelist,
        `About ${freeMb.toFixed(0)} MB of the ${totalMb.toFixed(0)} MB file ` +
        `(${pct.toFixed(0)}%) is free pages left by past migrations and deletions. ` +
        'Compacting reclaims it.')
    } else {
      result.findings.push({
        label: `Database is ${totalMb.toFixed(0)} MB with ${pct.toFixed(0)}% reclaimable`,
        count: 0, detail: null, samples: null,
      })
    }

    const stats = await dbGet(
      `SELECT COUNT(*) AS c FROM sqlite_master WHERE name = 'sqlite_stat1'`)
    if (!stats?.c) {
      addFinding(result, 'Query planner has no statistics', 1,
        'Without statistics SQLite can choose a poor plan for the catalog queries.')
    }

    if (result.status === 'issues') {
      result.repairable = true
      result.repairLabel = 'Compact and analyse database'
      result.willChange = [
        freelist > 0
          ? `Compact data.db, reclaiming roughly ${freeMb.toFixed(0)} MB.`
          : 'Compact data.db.',
        'Recalculate query planner statistics.',
        'No games, metadata, images or settings are changed — this only rewrites the file more compactly.',
        'Atlas will be busy while this runs. On a large database it can take a minute or two, and it should not be interrupted.',
      ]
    }
  } catch (err) {
    result.status = 'error'
    result.error = err.message
  }
  return result
}

// ── runner ───────────────────────────────────────────────────────────────────

const runClientAudit = async (ctx = {}, { owner = ctx } = {}) => {
  const startedAt = Date.now()
  const sections = []
  const checks = [
    () => auditConfig(ctx),
    () => auditBrowseIndex(),
    () => auditBrowseInstall(),
    () => auditDatabaseIntegrity(),
    () => auditLibraryFiles(ctx),
    () => auditMedia(ctx),
    () => auditImageCache(ctx, owner),
    () => auditMaintenance(),
  ]
  for (const check of checks) {
    try {
      sections.push(await check())
    } catch (err) {
      const failed = section('unknown', 'Check failed', '')
      failed.status = 'error'
      failed.error = err.message
      sections.push(failed)
    }
    await yieldToLoop()
  }
  return {
    sections,
    durationMs: Date.now() - startedAt,
    totalIssues: sections.reduce((sum, s) => sum + (s.count || 0), 0),
    erroredSections: sections.filter((s) => s.status === 'error').length,
  }
}

// ── repairs ──────────────────────────────────────────────────────────────────

const repairDatabaseSection = async () => {
  const changes = []
  await withTransaction('audit.orphanSweep', dbRun, async () => {
    for (const table of RECORD_CHILD_TABLES) {
      if (!(await tableExists(table))) continue
      const res = await dbRun(
        `DELETE FROM ${table}
          WHERE record_id IS NOT NULL
            AND record_id NOT IN (SELECT record_id FROM games)`)
      if (res?.changes) changes.push(`${table}: removed ${res.changes} orphaned row(s)`)
    }
  })
  return { changes }
}

const repairMediaSection = async (ctx) => {
  const imagesDir = ctx?.imagesDir || (ctx?.dataDir ? path.join(ctx.dataDir, 'images') : null)
  const changes = []

  const deadIn = async (table) => {
    if (!(await tableExists(table))) return []
    const rows = await dbAll(
      `SELECT rowid, path FROM ${table}
        WHERE path IS NOT NULL AND path != '' AND path NOT LIKE 'http%'`)
    return rows.filter((row) => !fs.existsSync(resolveAuditImagePath(row.path, ctx, imagesDir))).map((row) => row.rowid)
  }

  const deadBanners = await deadIn('banners')
  const deadAssets = await deadIn('media_assets')
  const deadPreviews = await deadIn('previews')

  await withTransaction('audit.mediaRefs', dbRun, async () => {
    const purge = async (table, ids) => {
      if (!ids.length) return
      for (let i = 0; i < ids.length; i += 400) {
        const slice = ids.slice(i, i + 400)
        await dbRun(
          `DELETE FROM ${table} WHERE rowid IN (${slice.map(() => '?').join(', ')})`, slice)
      }
      changes.push(`${table}: cleared ${ids.length} dead reference(s)`)
    }
    await purge('banners', deadBanners)
    await purge('media_assets', deadAssets)
    await purge('previews', deadPreviews)

    if (await tableExists('media_assets')) {
      const res = await dbRun(
        `DELETE FROM media_assets
          WHERE record_id IS NOT NULL
            AND record_id NOT IN (SELECT record_id FROM games)`)
      if (res?.changes) changes.push(`media_assets: removed ${res.changes} row(s) for deleted games`)
    }
  })
  return { changes }
}

const repairFilesSection = async () => {
  // Reuses the existing stale-executable repair rather than a second
  // implementation of launcher discovery.
  const { repairStaleVersionExecutables } = require('./repair')
  const summary = await repairStaleVersionExecutables()
  const fixed = summary?.fixed ?? summary?.repaired ?? 0
  return {
    changes: fixed
      ? [`versions: re-pointed ${fixed} launcher path(s)`]
      : ['No launcher paths needed changing.'],
  }
}

const repairMaintenanceSection = async () => {
  const changes = []
  return withWriteLock('audit.vacuum', async () => {
  const before = (await dbGet(`PRAGMA page_count`))?.page_count || 0
  const pageSize = (await dbGet(`PRAGMA page_size`))?.page_size || 4096
  // VACUUM cannot run inside a transaction and takes an exclusive lock for its
  // duration, which is why it is a deliberate, user-initiated action rather than
  // something on a boot path.
  await dbRun('VACUUM')
  const after = (await dbGet(`PRAGMA page_count`))?.page_count || 0
  const reclaimedMb = ((before - after) * pageSize) / 1024 / 1024
  changes.push(reclaimedMb > 0
    ? `Compacted data.db, reclaimed ${reclaimedMb.toFixed(0)} MB`
    : 'Compacted data.db')
  await dbRun('ANALYZE')
  changes.push('Recalculated query planner statistics')
  return { changes }
  })
}

const repairBrowseIndexSection = async ({ onProgress } = {}) => {
  const { rebuildCatalogIndex } = require('./catalogIndex')
  const summary = await rebuildCatalogIndex({ onProgress })
  return {
    changes: [
      `Rebuilt the browse index: ${(summary.totalRows || 0).toLocaleString()} entries in ` +
      `${((summary.durationMs || 0) / 1000).toFixed(1)}s`,
      `Resolved ${(summary.steamLinks || 0).toLocaleString()} Steam link(s)`,
    ],
  }
}

// Only the index flag changes. Recompute inside the write lock so a repair
// cannot apply a stale snapshot over a concurrent catalog update.
const repairBrowseInstall = async () => {
  let changed = 0
  await withTransaction('audit.browseInstall', dbRun, async () => {
    for (const { id, actual } of await browseInstallDrift()) {
      const res = await dbRun(`UPDATE catalog_index SET is_installed = ?
        WHERE local_record_id IS ? AND is_installed != ?`, [actual, id, actual])
      changed += res.changes
    }
  })
  return { changes: [`Updated ${changed} Browse index entr${changed === 1 ? 'y' : 'ies'}.`] }
}

// Never expand an approved list. File identity checks preserve cache that
// arrived or was replaced after the preview, even inside a reviewed folder.
const repairImageCache = async (ctx, owner) => {
  const plan = cacheReviews.get(owner)
  cacheReviews.delete(owner)
  if (!plan) throw new Error('Run Full client check to review the cache before cleaning it.')
  const { imagesDir, realRoot, folders } = plan
  if (await fs.promises.realpath(imagesDir) !== realRoot) {
    throw new Error('The cache location changed. Run Full client check again.')
  }
  const changes = []
  for (const folder of folders) {
    const references = await activeCacheReferences(ctx, imagesDir)
    if (await dbGet('SELECT 1 FROM games WHERE record_id = ?', [folder.id])) {
      changes.push(`Skipped ID ${folder.id}: it is now in the Library.`)
      continue
    }
    const dir = path.join(realRoot, folder.id)
    const current = lstatOrMissing(dir)
    if (!current?.isDirectory() || current.ino !== folder.identity.ino || current.dev !== folder.identity.dev) {
      changes.push(`Skipped ID ${folder.id}: its folder changed.`)
      continue
    }
    let removed = 0
    let skipped = 0
    for (const file of folder.files) {
      const target = path.join(dir, file.name)
      const resolved = path.resolve(imagesDir, folder.id, file.name)
      const referenceKey = process.platform === 'win32' ? resolved.toLowerCase() : resolved
      const stat = lstatOrMissing(target)
      if (!stat?.isFile() || stat.ino !== file.stat.ino || stat.dev !== file.stat.dev ||
          stat.size !== file.stat.size || stat.mtimeMs !== file.stat.mtimeMs || references.has(referenceKey)) {
        skipped += 1
        continue
      }
      try {
        fs.unlinkSync(target)
        removed += 1
      } catch (err) {
        changes.push(`ID ${folder.id}: could not remove ${file.name} (${err.code || err.message}).`)
      }
    }
    let removedFolder = false
    try {
      fs.rmdirSync(dir)
      removedFolder = true
    } catch (err) {
      if (!['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(err.code)) {
        changes.push(`ID ${folder.id}: could not remove its empty folder (${err.code || err.message}).`)
      }
    }
    changes.push(`ID ${folder.id}: removed ${removed} file(s)${removedFolder ? ' and the empty folder' : ''}${skipped ? `, skipped ${skipped} changed or in-use file(s)` : ''}.`)
  }
  return { changes }
}

const repairClientAuditSection = async (sectionId, ctx = {}, options = {}) => {
  switch (sectionId) {
    case 'database': return repairDatabaseSection()
    case 'media': return repairMediaSection(ctx)
    case 'imageCache': return repairImageCache(ctx, options.owner || ctx)
    case 'browseInstall': return repairBrowseInstall()
    case 'files': return repairFilesSection()
    case 'maintenance': return repairMaintenanceSection()
    case 'browseIndex': return repairBrowseIndexSection(options)
    case 'config':
      return { changes: ['Configuration is cleaned automatically at startup; nothing to do here.'] }
    default:
      throw new Error(`Unknown audit section: ${sectionId}`)
  }
}

module.exports = { runClientAudit, repairClientAuditSection }
