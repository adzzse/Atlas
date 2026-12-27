// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { useState } from 'react'
import { useMouseShortcuts } from '../src/hooks/useMouseShortcuts.js'
import { useViewHistory } from '../src/hooks/useViewHistory.js'
import { buildShortcutIndex, readBindings } from '../src/lib/keyboardShortcuts.js'
import PreviewLightbox from '../src/components/detail/page/PreviewLightbox.jsx'
import registerMouseNavigation from '../electron/mouseNavigation.js'

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  delete window.electronAPI
  sessionStorage.clear()
})

// Keep the same page identities as App without its unrelated IPC setup.
const snapshot = (view) => ({
  ...view,
  view: view.key.startsWith('game:') ? 'detail' : view.key,
  game: view.key.startsWith('game:') ? { id: view.key } : null,
  collectionId: null,
  savedFilterId: '',
})

// Run the real preload so native commands exercise the same subscription as Atlas.
const setup = (index = buildShortcutIndex(readBindings({}))) => {
  const ipcRenderer = new EventEmitter()
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../electron/preload.js'), 'utf8'), {
    require: () => ({ ipcRenderer, contextBridge: { exposeInMainWorld: (name, api) => {
      if (name === 'electronAPI') window.electronAPI = api
    } } }),
    process: { platform: 'win32' }, console,
  })
  const hook = renderHook(() => {
    const [view, setView] = useState(() => snapshot({ key: 'library', filters: { text: '' } }))
    const { handleGoBack, handleGoForward } = useViewHistory(view, setView)
    useMouseShortcuts(index, (actionId) => {
      if (actionId === 'navigateBack') handleGoBack()
      if (actionId === 'navigateForward') handleGoForward()
    })
    return { view, setView }
  })
  return {
    ...hook,
    ipcRenderer,
    open: (view) => act(() => hook.result.current.setView(snapshot(view))),
    command: (direction) => act(() => ipcRenderer.emit('navigate-history', {}, direction)),
  }
}

describe('mouse navigation history', () => {
  it('goes back and forward through views and retains their filters', () => {
    const { result, open, command } = setup()
    open({ key: 'library', filters: { text: 'find me' } })
    open({ key: 'game:1', title: 'First' })
    open({ key: 'game:2', title: 'Second' })
    command('back')
    expect(result.current.view.title).toBe('First')
    command('back')
    expect(result.current.view.filters.text).toBe('find me')
    command('forward')
    expect(result.current.view.title).toBe('First')
    command('forward')
    expect(result.current.view.title).toBe('Second')
  })

  it('ignores history boundaries and clears the forward branch after a new destination', () => {
    const { result, open, command } = setup()
    command('back')
    expect(result.current.view.key).toBe('library')
    open({ key: 'wishlist' })
    open({ key: 'downloads' })
    command('back')
    open({ key: 'collections' })
    command('forward')
    expect(result.current.view.key).toBe('collections')
    command('back')
    expect(result.current.view.key).toBe('wishlist')
  })

  it('updates the current game without adding history for background refreshes', () => {
    const { result, open, command } = setup()
    open({ key: 'game:1', title: 'Before' })
    open({ key: 'game:1', title: 'After' })
    command('back')
    expect(result.current.view.key).toBe('library')
    command('forward')
    expect(result.current.view.title).toBe('After')
    command('volume-up')
    expect(result.current.view.title).toBe('After')
  })

  it.each(['role="dialog"', 'class="fixed inset-0"'])('keeps an open modal or lightbox in place: %s', (attribute) => {
    const { result, open, command } = setup()
    open({ key: 'game:1' })
    document.body.innerHTML = `<div ${attribute}></div>`
    command('back')
    expect(result.current.view.key).toBe('game:1')
    document.body.innerHTML = ''
    command('back')
    expect(result.current.view.key).toBe('library')
  })

  it('removes only its own subscription on rerender and unmount', () => {
    const { open, unmount, ipcRenderer } = setup()
    const other = vi.fn()
    window.electronAPI.onNavigateHistory(other)
    open({ key: 'downloads' })
    expect(ipcRenderer.listenerCount('navigate-history')).toBe(2)
    unmount()
    ipcRenderer.emit('navigate-history', {}, 'back')
    expect(other).toHaveBeenCalledExactlyOnceWith('back')
    expect(ipcRenderer.listenerCount('navigate-history')).toBe(1)
  })

  it('uses the configured binding for native and DOM side buttons', () => {
    const { result, open, command } = setup({ Mouse3: 'navigateForward', Mouse4: 'navigateBack' })
    open({ key: 'downloads' })
    command('forward')
    expect(result.current.view.key).toBe('library')

    const event = new MouseEvent('mousedown', { button: 3, cancelable: true })
    act(() => window.dispatchEvent(event))
    expect(event.defaultPrevented).toBe(true)
    expect(result.current.view.key).toBe('downloads')
  })

  it('does not navigate on an unbound native side button', () => {
    const { result, open, command } = setup({})
    open({ key: 'downloads' })
    command('back')
    expect(result.current.view.key).toBe('downloads')
  })

  it('closes the preview on native Back without stepping through previews or view history', () => {
    const { result, open, command } = setup()
    open({ key: 'game:1' })
    const onClose = vi.fn()
    const onPrev = vi.fn()
    const lightbox = render(
      <PreviewLightbox previews={['a.png', 'b.png']} lightboxIndex={1} onClose={onClose} onPrev={onPrev} />,
    )
    command('forward')
    expect(onClose).not.toHaveBeenCalled()
    command('back')
    expect(onClose).toHaveBeenCalledOnce()
    expect(onPrev).not.toHaveBeenCalled()
    expect(result.current.view.key).toBe('game:1')
    lightbox.unmount()
    command('back')
    expect(result.current.view.key).toBe('library')
  })

  it('gives the preview the DOM Back button even when it is assigned to another action', () => {
    const { result, open } = setup({ Mouse3: 'navigateForward' })
    open({ key: 'game:1' })
    const onClose = vi.fn()
    render(<PreviewLightbox previews={['a.png']} lightboxIndex={0} onClose={onClose} />)
    const back = new MouseEvent('mousedown', { button: 3, cancelable: true })
    act(() => window.dispatchEvent(back))
    expect(back.defaultPrevented).toBe(true)
    expect(onClose).toHaveBeenCalledOnce()
    expect(result.current.view.key).toBe('game:1')
  })
})

// Exercise the same callback installed in the main and Properties windows.
it('forwards only native Back/Forward commands to the owning renderer', () => {
  const webContents = Object.assign(new EventEmitter(), { send: vi.fn() })
  const win = Object.assign(new EventEmitter(), { webContents })
  registerMouseNavigation(win)
  for (const command of ['browser-backward', 'browser-forward', 'volume-up']) {
    win.emit('app-command', {}, command)
  }
  expect(webContents.send.mock.calls).toEqual([
    ['navigate-history', 'back'], ['navigate-history', 'forward'],
  ])
})

// Windows Chromium can deliver MB4/MB5 directly without emitting an app-command.
it.each(['back', 'forward'])('handles the native %s mouse button exactly once on release', (button) => {
  const webContents = Object.assign(new EventEmitter(), { send: vi.fn() })
  registerMouseNavigation(Object.assign(new EventEmitter(), { webContents }))
  for (const type of ['mouseDown', 'mouseUp']) {
    const event = { preventDefault: vi.fn() }
    webContents.emit('before-mouse-event', event, { type, button })
    expect(event.preventDefault).toHaveBeenCalledOnce()
    if (type === 'mouseDown') expect(webContents.send).not.toHaveBeenCalled()
  }
  expect(webContents.send).toHaveBeenCalledExactlyOnceWith('navigate-history', button)
  for (const other of ['left', 'middle', 'right']) {
    const event = { preventDefault: vi.fn() }
    webContents.emit('before-mouse-event', event, { type: 'mouseUp', button: other })
    expect(event.preventDefault).not.toHaveBeenCalled()
  }
  expect(webContents.send).toHaveBeenCalledTimes(1)
})

// A late detail fetch must not undo Back or overwrite a newer selection.
it.each([null, { record_id: 2, title: 'Second' }])('ignores a stale game fetch after leaving its detail: %j', async (destination) => {
  const source = fs.readFileSync(path.join(__dirname, '../src/App.jsx'), 'utf8')
  const prefix = 'const selectGame = useCallback('
  const start = source.indexOf(prefix) + prefix.length
  const callback = source.slice(start, source.indexOf(', [wishlistIdentityKeys])', start))
  let selectedGame
  let resolveGame
  const selectGame = vm.runInNewContext(`(${callback})`, {
    setShowSearchSidebar: () => {},
    viewUnderDetailIsLiveRef: { current: true },
    withWishlistStates: (games) => games,
    wishlistIdentityKeys: new Set(),
    getLocalRecordIdForCatalogRow: () => null,
    getWishlistIdentityKey: (game) => String(game.record_id),
    normalizeGameForRenderer: (game) => game,
    setSelectedGame: (next) => { selectedGame = typeof next === 'function' ? next(selectedGame) : next },
    window: { electronAPI: { getGame: () => new Promise((resolve) => { resolveGame = resolve }) } },
    console,
  })
  selectGame({ record_id: 1, title: 'First' })
  selectedGame = destination
  resolveGame({ record_id: 1, title: 'Refreshed First' })
  await Promise.resolve()
  expect(selectedGame).toEqual(destination)
})

it('clears a restored local detail when its record was deleted', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/App.jsx'), 'utf8')
  const prefix = 'const selectGame = useCallback('
  const start = source.indexOf(prefix) + prefix.length
  const callback = source.slice(start, source.indexOf(', [wishlistIdentityKeys])', start))
  let selectedGame
  const selectGame = vm.runInNewContext(`(${callback})`, {
    withWishlistStates: (games) => games,
    wishlistIdentityKeys: new Set(),
    getWishlistIdentityKey: (game) => String(game.record_id),
    normalizeGameForRenderer: (game) => game,
    setSelectedGame: (next) => { selectedGame = typeof next === 'function' ? next(selectedGame) : next },
    window: { electronAPI: { getGame: async () => null } },
    console,
  })
  selectGame({ record_id: 1, title: 'Deleted title' }, true)
  await Promise.resolve()
  expect(selectedGame).toBeNull()
})
