'use strict'

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { buildStructuredImportPath } = require('./importRules')

const DEFAULT_MULTI_VERSION_STRUCTURE = '{title}/{version}'

const pathKey = (value) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)

// Treat a version folder as occupied even if it is another game's parent.
function contains(parent, child) {
  const relative = path.relative(pathKey(parent), pathKey(child))
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

// The existing install owns its entire flat folder. Move only an Atlas
// extraction we can identify, and only when Add Version actually needs it.
function planArchiveLayout({ root, format, multiFormat, game, versions, add }) {
  const ordinaryPath = buildStructuredImportPath(root, format, game)
  const installed = versions.filter((entry) => entry.game_path && fs.existsSync(entry.game_path))
  if (!add || !installed.length) return { path: ordinaryPath }

  const template = /\{\s*version\s*\}/i.test(multiFormat || '') ? multiFormat : DEFAULT_MULTI_VERSION_STRUCTURE
  let target = buildStructuredImportPath(root, template, game)
  const flat = installed.find((entry) => (
    !/\{\s*version\s*\}/i.test(format)
    && ['download', 'archive'].includes(entry.source)
    && pathKey(entry.game_path) === pathKey(ordinaryPath)
  ))
  const move = flat && {
    ...flat,
    to: buildStructuredImportPath(root, template, { ...game, version: flat.version }),
  }
  if (move && (!contains(root, move.to) || contains(move.to, move.game_path))) {
    throw new Error('Choose a multi-version structure that places each version in its own folder.')
  }
  // A newly extracted version must not become part of a manually managed
  // build's directory. Uninstalling that build would delete the new one too.
  const containing = installed
    .filter((entry) => entry !== flat && contains(entry.game_path, target))
    .sort((a, b) => a.game_path.length - b.game_path.length)[0]
  if (containing) {
    if (!contains(root, containing.game_path) || pathKey(containing.game_path) === pathKey(root)) {
      throw new Error('The multi-version destination is inside a manually managed installation. Choose another Library structure.')
    }
    const folder = path.resolve(containing.game_path)
    const relative = path.relative(folder, target) || path.basename(target)
    target = path.join(path.dirname(folder), path.basename(folder) + ' (versions)', relative)
  }
  return { path: target, move, staged: true, root: path.resolve(root) }
}

// Use a sibling of the library contents so an extraction failure never
// writes inside a folder that belongs to the previous version.
const archiveStagePath = (root) => path.join(path.resolve(root), '.atlas-extract-' + randomUUID())

// Check existing ancestors as well as lexical containment. An NTFS junction
// in the template must not send an automatic move outside the library.
async function assertLibraryPath(root, target) {
  if (!contains(root, target) || pathKey(root) === pathKey(target)) {
    throw new Error('The version folder must be inside the Library.')
  }
  const physicalRoot = await fsp.realpath(root)
  let current = target
  while (pathKey(current) !== pathKey(root)) {
    const info = await fsp.lstat(current).catch((err) => {
      if (err.code !== 'ENOENT') throw err
      return null
    })
    if (info && (info.isSymbolicLink() || !contains(physicalRoot, await fsp.realpath(current)))) {
      throw new Error('A version folder resolves outside the usual Library layout: ' + current)
    }
    current = path.dirname(current)
  }
}

// Move only into an unoccupied directory so neither a concurrent install
// nor a stale preview can overwrite another version's files.
async function moveIntoEmptyPath(from, to) {
  await fsp.mkdir(path.dirname(to), { recursive: true })
  try {
    await fsp.lstat(to)
    throw new Error('The version destination already exists: ' + to)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  await fsp.rename(from, to)
}

// The save callback owns the database transaction. Keep an undo stack until
// it commits so a failed rename or database write restores the previous game.
async function placeArchiveLayout({ layout, stagedPath, finalPath, persist }) {
  const { move, root } = layout
  const undo = []
  const temporary = move ? archiveStagePath(root) : null
  await assertLibraryPath(root, stagedPath)
  await assertLibraryPath(root, finalPath)
  if (move) {
    await assertLibraryPath(root, move.game_path)
    await assertLibraryPath(root, move.to)
  }
  try {
    return await persist(async () => {
      if (move) {
        await fsp.rename(move.game_path, temporary)
        undo.push(async () => {
          const parents = new Set()
          if (contains(move.game_path, move.to) || contains(move.game_path, finalPath)) {
            // Only remove Atlas-created empty template directories.
            for (const child of [move.to, finalPath]) {
              let parent = path.dirname(child)
              while (contains(move.game_path, parent)) {
                parents.add(parent)
                if (pathKey(parent) === pathKey(move.game_path)) break
                parent = path.dirname(parent)
              }
            }
          }
          for (const parent of [...parents].sort((a, b) => b.length - a.length)) {
            await fsp.rmdir(parent).catch((err) => { if (err.code !== 'ENOENT') throw err })
          }
          await fsp.rename(temporary, move.game_path)
        })
        await moveIntoEmptyPath(temporary, move.to)
        undo.push(() => fsp.rename(move.to, temporary))
      }
      await moveIntoEmptyPath(stagedPath, finalPath)
      undo.push(() => fsp.rename(finalPath, stagedPath))
    })
  } catch (error) {
    try {
      for (const revert of undo.reverse()) await revert()
    } catch (rollbackError) {
      throw new Error(`${error.message}. Could not restore the prior layout: ${rollbackError.message}. Check ${temporary || stagedPath}.`, { cause: error })
    }
    throw error
  }
}

module.exports = { DEFAULT_MULTI_VERSION_STRUCTURE, planArchiveLayout, archiveStagePath, placeArchiveLayout, contains, pathKey }
