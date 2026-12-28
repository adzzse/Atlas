// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import GameDetailPage from '../src/components/detail/GameDetailPage.jsx'
import Interface from '../src/components/settings/Interface.jsx'

// About is available in the overflow menu when it is not pinned.
const toggleAbout = () => {
  fireEvent.click(screen.getByRole('button', { name: 'More game actions' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'About & Description' }))
}

beforeEach(() => {
  window.electronAPI = {
    getPreviews: vi.fn(async () => []),
    getConfig: vi.fn(async () => ({})),
    onGameUpdated: vi.fn(() => () => {}),
    getCachedF95Changelog: vi.fn(async () => null),
    updateLinksGet: vi.fn(async () => ({ ok: true, changelog: 'v2.0\nFixed saves' })),
  }
})

afterEach(() => { cleanup(); delete window.electronAPI })

// Use the real About control so the test also guards when the request begins.
const renderGame = async (game) => {
  await act(async () => { render(<GameDetailPage game={{ record_id: 1, title: 'Example', versions: [], ...game }} />) })
  expect(window.electronAPI.updateLinksGet).not.toHaveBeenCalled()
  toggleAbout()
  await act(async () => {})
}

test('the saved Interface preference opens About on entry and keeps the manual choice during refresh', async () => {
  const { buildDefaultConfig } = require('../electron/config/configSchema.js')
  let config = buildDefaultConfig()
  expect(config.Interface.autoOpenGameAbout).toBe(false)
  window.electronAPI.getConfig.mockImplementation(async () => config)
  window.electronAPI.saveSettings = vi.fn(async (settings) => {
    config = { ...config, Interface: { ...config.Interface, ...settings.Interface } }
    return { success: true }
  })

  const settings = render(<Interface />)
  await act(async () => {})
  const checkbox = screen.getByRole('checkbox', { name: 'Open game About by default' })
  expect(checkbox.checked).toBe(false)
  await act(async () => { fireEvent.click(checkbox) })
  expect(window.electronAPI.saveSettings).toHaveBeenCalledWith({ Interface: { autoOpenGameAbout: true } })
  settings.unmount()

  const game = { record_id: 1, title: 'Example', versions: [], overview: 'Example description' }
  const detail = render(<GameDetailPage game={game} />)
  expect(await screen.findByText('Example description')).toBeTruthy()
  toggleAbout()
  await act(async () => { detail.rerender(<GameDetailPage game={{ ...game, isFavorite: true }} />) })
  expect(screen.queryByText('Example description')).toBeNull()
  await act(async () => { detail.rerender(<GameDetailPage game={{ ...game, record_id: 2 }} />) })
  expect(screen.getByText('Example description')).toBeTruthy()
  detail.unmount()

  const reopenedSettings = render(<Interface />)
  await act(async () => {})
  const savedCheckbox = screen.getByRole('checkbox', { name: 'Open game About by default' })
  expect(savedCheckbox.checked).toBe(true)
  await act(async () => { fireEvent.click(savedCheckbox) })
  reopenedSettings.unmount()

  await act(async () => { render(<GameDetailPage game={game} />) })
  expect(screen.queryByText('Example description')).toBeNull()
})

test('a late default cannot reopen About after the player closes it', async () => {
  let loadConfig
  window.electronAPI.getConfig.mockImplementationOnce(() => new Promise((resolve) => { loadConfig = resolve }))
  const game = { record_id: 1, title: 'Example', versions: [], overview: 'Example description' }
  render(<GameDetailPage game={game} />)
  toggleAbout()
  expect(screen.getByText('Example description')).toBeTruthy()
  toggleAbout()
  await act(async () => { loadConfig({ Interface: { autoOpenGameAbout: true } }) })
  expect(screen.queryByText('Example description')).toBeNull()
})

test('About shows the changelog for the linked F95 thread', async () => {
  await renderGame({ f95_id: 42 })
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledWith({ threadId: 42 })
  expect(screen.getByText('Changelog')).toBeTruthy()
  expect(screen.getByText('v2.0 Fixed saves').textContent).toBe('v2.0\nFixed saves')
})

test('About refreshes a pre-fix snapshot and replaces the truncated catalog description', async () => {
  window.electronAPI.getCachedF95Changelog.mockResolvedValueOnce({
    version: '', fetchedAt: Date.now(), overview: null, changelog: 'Old notes with download mirrors',
  })
  window.electronAPI.updateLinksGet.mockResolvedValueOnce({
    ok: true, overview: 'In Gatekeeper 17, choose who passes the gate.', changelog: 'First release',
  })
  await renderGame({ f95Id: 42, overview: 'In' })
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledWith({ threadId: 42, force: true })
  expect(screen.getByText('In Gatekeeper 17, choose who passes the gate.')).toBeTruthy()
  expect(screen.getByText('First release')).toBeTruthy()
})

test('About displays the cached full overview with its original block alignment', async () => {
  window.electronAPI.getCachedF95Changelog.mockResolvedValueOnce({
    version: '', fetchedAt: Date.now(), changelog: '',
    overview: 'A complete centered paragraph.\nA right-aligned signoff.',
    overviewLayout: { blocks: [
      { align: 'center', runs: [{ text: 'A complete centered paragraph.' }] },
      { align: 'right', runs: [{ text: 'A right-aligned signoff.' }] },
    ] },
  })
  await renderGame({ f95Id: 42, overview: 'A complete' })
  expect(screen.getByText('A complete centered paragraph.').style.textAlign).toBe('center')
  expect(screen.getByText('A right-aligned signoff.').style.textAlign).toBe('right')
  expect(window.electronAPI.updateLinksGet).not.toHaveBeenCalled()
})

test('About refreshes an alignment-only cache and renders inline bold as text', async () => {
  const overview = 'Before the gate opens.'
  window.electronAPI.getCachedF95Changelog.mockResolvedValueOnce({
    version: '', fetchedAt: Date.now(), changelog: '', overview,
    overviewLayout: [{ align: 'center', text: overview }],
  })
  window.electronAPI.updateLinksGet.mockResolvedValueOnce({
    ok: true, changelog: '', overview,
    overviewLayout: { blocks: [{ align: 'center', runs: [
      { text: 'Before ' }, { text: 'the gate', bold: true }, { text: ' opens.' },
    ] }] },
  })
  await renderGame({ f95Id: 42 })
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledWith({ threadId: 42, force: true })
  const emphasized = screen.getByText('the gate')
  expect(emphasized.tagName).toBe('STRONG')
  expect(emphasized.parentElement.style.textAlign).toBe('center')
  expect(emphasized.parentElement.textContent).toBe(overview)
})

test('About keeps the custom description when the thread has its own overview', async () => {
  window.electronAPI.updateLinksGet.mockResolvedValueOnce({
    ok: true, overview: 'Forum overview', changelog: 'First release',
  })
  await renderGame({ f95Id: 42, overview: 'My description', has_local_overview: 1 })
  expect(screen.getByText('My description')).toBeTruthy()
  expect(screen.queryByText('Forum overview')).toBeNull()
  expect(screen.getByText('First release')).toBeTruthy()
})

test('About keeps the description available when F95 needs a sign-in', async () => {
  window.electronAPI.updateLinksGet.mockResolvedValueOnce({ ok: false, code: 'NO_SESSION' })
  await renderGame({ f95Id: 42, overview: 'Example description' })
  expect(screen.getByText('Example description')).toBeTruthy()
  expect(screen.getByText('Sign in to F95zone in Settings to view the changelog.')).toBeTruthy()
})

test('About skips the F95 request for an unlinked game', async () => {
  await renderGame({ overview: 'Example description' })
  expect(window.electronAPI.updateLinksGet).not.toHaveBeenCalled()
  expect(screen.queryByText('Changelog')).toBeNull()
})

test('About shows a fresh local snapshot and expands the original version history', async () => {
  window.electronAPI.getCachedF95Changelog.mockResolvedValueOnce({
    version: 'v2.0', fetchedAt: Date.now(), changelog: 'v1.0\nFirst release\n\nv2.0\nFixed saves',
  })
  await renderGame({ f95_id: 42, latestVersion: '2.0' })
  expect(window.electronAPI.getCachedF95Changelog).toHaveBeenCalledWith({ threadId: 42 })
  expect(window.electronAPI.updateLinksGet).not.toHaveBeenCalled()
  expect(screen.getByText('v2.0 Fixed saves')).toBeTruthy()
  expect(screen.queryByText(/First release/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show full changelog' }))
  expect(screen.getByText('v1.0 First release v2.0 Fixed saves')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
  expect(screen.queryByText(/First release/)).toBeNull()
})

test('About shows cached notes while quietly checking a newer catalog version', async () => {
  window.electronAPI.getCachedF95Changelog.mockResolvedValueOnce({
    version: 'v1.0', fetchedAt: Date.now() - 10 * 60 * 1000, changelog: 'v1.0\nFirst release',
  })
  let finish
  window.electronAPI.updateLinksGet.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await renderGame({ f95_id: 42, latestVersion: '2.0' })
  expect(screen.getByText('v1.0 First release')).toBeTruthy()
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledWith({ threadId: 42, force: true })
  await act(async () => { finish({ ok: true, version: 'v2.0', changelog: 'v2.0\nFixed saves' }) })
  expect(screen.getByText('v2.0 Fixed saves')).toBeTruthy()
  expect(screen.queryByText(/First release/)).toBeNull()
})

test('About keeps the saved snapshot if revalidation fails', async () => {
  window.electronAPI.getCachedF95Changelog.mockResolvedValueOnce({
    version: '', fetchedAt: Date.now() - 25 * 60 * 60 * 1000, changelog: 'Saved offline',
  })
  window.electronAPI.updateLinksGet.mockRejectedValueOnce(new Error('offline'))
  await renderGame({ f95_id: 42 })
  expect(screen.getByText('Saved offline')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toBe('Could not refresh from F95zone. Showing saved changelog.')
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledWith({ threadId: 42, force: true })
})

test('About treats a fresh empty snapshot as a successful lookup', async () => {
  window.electronAPI.getCachedF95Changelog.mockResolvedValueOnce({
    version: '', fetchedAt: Date.now(), changelog: '',
  })
  await renderGame({ f95_id: 42 })
  expect(window.electronAPI.updateLinksGet).not.toHaveBeenCalled()
  expect(screen.queryByText('Changelog')).toBeNull()
})

test('About folds a long changelog without recognizable version headings', async () => {
  window.electronAPI.getCachedF95Changelog.mockResolvedValueOnce({
    version: '', fetchedAt: Date.now(), changelog: Array.from({ length: 12 }, (_, i) => 'Change entry ' + i).join('\n'),
  })
  await renderGame({ f95_id: 42 })
  expect(screen.getByText(/Change entry 0/)).toBeTruthy()
  expect(screen.queryByText(/Change entry 11/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show full changelog' }))
  expect(screen.getByText(/Change entry 11/)).toBeTruthy()
})
