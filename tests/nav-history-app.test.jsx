// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { comboFromEvent } from '../src/lib/keyboardShortcuts.js'
import { useViewHistory } from '../src/hooks/useViewHistory.js'
import { loadHistory, saveHistory } from '../src/lib/navigationHistory.js'

const app = readFileSync(join(__dirname, '../src/App.jsx'), 'utf8')
const page = (view, extra = {}) => ({ view, game: null, savedFilterId: '', collectionId: null, ...extra })

afterEach(() => {
  cleanup()
  sessionStorage.clear()
})

describe('view history wired into App', () => {
  it('records committed page state and uses the shared Back handler for the detail action', () => {
    const snapshot = app.slice(app.indexOf('const navigationSnapshot ='), app.indexOf('// Which records the bulk dialog'))
    for (const value of ['mode: libraryMode', 'filters: activeFilters', 'savedFilterId: activeSavedFilterId', 'useViewHistory(navigationSnapshot, applySnapshot)']) {
      expect(snapshot).toContain(value)
    }
    const detailBack = app.slice(app.indexOf('const handleDetailBack ='), app.indexOf('const goHome ='))
    expect(detailBack).toContain('if (handleBackToView()) return')
    expect(detailBack).toContain('goBackToLibrary()')
    expect(app.includes('onBack={handleDetailBack}')).toBe(true)
    expect(app.includes('restoreOnBoot(browseOk, savedFilters)')).toBe(true)
    expect(app).not.toMatch(/aria-label="(?:Back|Forward)"|renderNavArrows|canGoBack|canGoForward/)
  })

  it('records the startup Library before titles and returns to it from the second detail', () => {
    const library = page('library')
    const { result } = renderHook(() => {
      const [view, setView] = useState(library)
      return { view, setView, ...useViewHistory(view, setView) }
    })
    act(() => result.current.setView(page('detail', { game: { record_id: 10 } })))
    act(() => result.current.setView(page('detail', { game: { record_id: 20 } })))
    act(() => result.current.handleBackToView())
    expect(result.current.view).toMatchObject({ view: 'library' })
  })

  it('waits for config before restoring the saved session and preserves forward history', () => {
    const library = page('library')
    const browse = page('browse')
    const downloads = page('downloads')
    saveHistory({ index: 1, entries: [library, browse, downloads] })
    const { result } = renderHook(() => {
      const [view, setView] = useState(library)
      const navigator = useViewHistory(view, (entry, allowBrowse) => {
        setView(entry.view === 'browse' && !allowBrowse ? library : entry)
      })
      return { view, ...navigator }
    })
    expect(result.current.view.view).toBe('library')
    expect(loadHistory().entries[1]).toEqual(browse)
    act(() => result.current.restoreOnBoot(false))
    expect(result.current.view.view).toBe('library')
    act(() => result.current.handleGoForward())
    expect(result.current.view.view).toBe('downloads')
    act(() => result.current.handleGoBack())
    expect(result.current.view.view).toBe('library')
  })
})

// Execute the current restore callback with state setters, like App's other
// IPC-heavy contract tests, so the assertions cover the actual restored data.
const restoreSetup = (browseAvailable = true) => {
  const prefix = 'const applySnapshot = useCallback('
  const start = app.indexOf(prefix) + prefix.length
  const body = app.slice(start, app.indexOf(', [fetchWishlistGames, gamesByRecordId', start))
  const setters = Object.fromEntries([
    'setLibraryMode', 'setLibraryView', 'setActiveSavedFilterId', 'setSelectedGame',
    'handleFilterChange', 'selectGame', 'fetchWishlistGames',
  ].map((name) => [name, vi.fn()]))
  const latestGame = { record_id: 1, title: 'Latest record' }
  const restore = runInNewContext(`(${body})`, {
    ...setters, browseAvailableRef: { current: browseAvailable }, libraryModeRef: { current: 'local' },
    builtInSavedFilters: [{ id: 'builtin-favorites', filters: { favoritesOnly: true } }],
    userSavedFilters: [], loadViewDefault: () => ({ text: '' }), selectedGame: null,
    uncoversViewUnderDetail: () => false, viewUnderDetailIsLiveRef: { current: true }, gamesByRecordId: new Map([[1, latestGame]]),
    pendingLibraryScrollTopRestoreRef: { current: null }, libraryScrollTopRef: { current: 250 },
  })
  return { restore, setters, latestGame }
}

it.each([
  ['library', 'local', 'grid'],
  ['favorites', 'local', 'grid'],
  ['collections', 'local', 'collections'],
  ['downloads', 'local', 'downloads'],
  ['wishlist', 'wishlist', 'grid'],
  ['browse', 'catalog', 'grid'],
])('restores the %s view and its live filters', (view, mode, layout) => {
  const { restore, setters } = restoreSetup()
  const filters = { text: 'retained search', collectionIds: ['2'] }
  restore(page(view, { filters, savedFilterId: 'retained-filter' }))
  expect(setters.setLibraryMode).toHaveBeenCalledWith(mode)
  expect(setters.setLibraryView).toHaveBeenCalledWith(layout)
  expect(setters.setActiveSavedFilterId).toHaveBeenCalledWith('retained-filter')
  expect(setters.handleFilterChange).toHaveBeenCalledWith(filters)
  expect(setters.setSelectedGame).toHaveBeenCalledWith(null)
})

it('rehydrates live Library details from the latest record and restores their origin', () => {
  const { restore, setters, latestGame } = restoreSetup()
  const oldGame = { record_id: 1, title: 'Snapshot record' }
  restore(page('detail', { game: oldGame, mode: 'wishlist', filters: { text: 'search' } }))
  expect(setters.setLibraryMode).toHaveBeenCalledWith('wishlist')
  expect(setters.selectGame).toHaveBeenCalledWith(latestGame, true)
})

it('reopens legacy Favorites and collection snapshots with their filters and saved sort', () => {
  const { restore, setters } = restoreSetup()
  restore(page('favorites', { savedFilterId: 'builtin-favorites' }))
  expect(setters.handleFilterChange).toHaveBeenCalledWith(expect.objectContaining({ favoritesOnly: true }))
  restore(page('collections', { collectionId: '2' }))
  expect(setters.setLibraryView).toHaveBeenLastCalledWith('grid')
  expect(setters.handleFilterChange).toHaveBeenLastCalledWith(expect.objectContaining({ collectionIds: ['2'] }))
})

it.each(['browse', 'detail'])('does not reopen a %s snapshot from a disabled catalog', (view) => {
  const { restore, setters } = restoreSetup(false)
  restore(page(view, { mode: 'catalog', game: { id: 1 }, filters: { text: 'catalog search' } }))
  expect(setters.setLibraryMode).toHaveBeenCalledWith('local')
  expect(setters.setLibraryView).toHaveBeenCalledWith('grid')
  expect(setters.selectGame).not.toHaveBeenCalled()
  expect(setters.handleFilterChange).toHaveBeenCalledWith({ text: '', collectionIds: [] })
})

it('loads Wishlist entries when replay enters Wishlist', () => {
  const { restore, setters } = restoreSetup()
  restore(page('wishlist'))
  expect(setters.fetchWishlistGames).toHaveBeenCalledOnce()
})

it('restores the loaded saved filter on the first reload', () => {
  const { restore, setters } = restoreSetup()
  const savedFilters = [{ id: 'my-filter', filters: { text: 'my search', collectionIds: ['1', '2'] } }]
  restore(page('library', { savedFilterId: 'my-filter' }), true, savedFilters)
  expect(setters.handleFilterChange).toHaveBeenCalledWith(expect.objectContaining({ text: 'my search', collectionIds: ['1', '2'] }))
})

it('reopens a valid detail even when its record is outside the current filtered list', () => {
  const { restore, setters } = restoreSetup()
  const game = { record_id: 2, title: 'Uninstalled title' }
  restore(page('detail', { game, mode: 'local', filters: { includeUninstalled: true } }))
  expect(setters.selectGame.mock.calls[0][0]).toEqual(game)
})

it('routes bare Backspace through history and leaves modified Backspace to bindings', () => {
  const prefix = 'const handleKeyDown = '
  const start = app.indexOf(prefix) + prefix.length
  const callback = app.slice(start, app.indexOf("\n    window.addEventListener('keydown', handleKeyDown)", start))
  const handleDetailBack = vi.fn()
  const goBackToLibrary = vi.fn()
  const dispatch = runInNewContext(`(${callback})`, {
    handleDetailBack, goBackToLibrary, comboFromEvent, selectedGame: { record_id: 1 },
    isTextInputTarget: () => false,
  })
  const preventDefault = vi.fn()
  dispatch({ key: 'Backspace', preventDefault })
  expect(preventDefault).toHaveBeenCalledOnce()
  expect(handleDetailBack).toHaveBeenCalledOnce()
  expect(goBackToLibrary).not.toHaveBeenCalled()
  dispatch({ key: 'Backspace', ctrlKey: true, preventDefault })
  expect(preventDefault).toHaveBeenCalledOnce()
  expect(handleDetailBack).toHaveBeenCalledOnce()
})

it('keeps an older Browse detail gated and distinguishes an older Wishlist detail', () => {
  const { restore, setters } = restoreSetup(false)
  const catalogGame = { id: 1, isMetadataOnly: true }
  const wishlistGame = { id: 2, wishlist_id: 7, isMetadataOnly: true }
  restore(page('detail', { game: catalogGame }))
  expect(setters.setLibraryMode).toHaveBeenLastCalledWith('local')
  expect(setters.selectGame).not.toHaveBeenCalled()

  restore(page('detail', { game: wishlistGame }))
  expect(setters.setLibraryMode).toHaveBeenLastCalledWith('wishlist')
  expect(setters.selectGame).toHaveBeenCalledWith(wishlistGame, true)
})
