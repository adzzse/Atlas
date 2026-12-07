// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import GameDetailPage from '../src/components/detail/GameDetailPage.jsx'

beforeEach(() => {
  window.electronAPI = {
    getPreviews: vi.fn(async () => []),
    getConfig: vi.fn(async () => ({})),
    onGameUpdated: vi.fn(() => () => {}),
    launchGame: vi.fn(async () => ({ success: true })),
    onGameRunState: vi.fn(() => () => {}),
    openExternalUrl: vi.fn(async () => {}),
    setSelectedGameVersion: vi.fn(async () => ({ success: true })),
    refreshGameMedia: vi.fn(async () => ({
      success: true, failed: 2, errors: ['CDN timed out'], previewUrls: [],
    })),
  }
})

afterEach(() => { cleanup(); vi.restoreAllMocks(); delete window.electronAPI })

// Render the real action bar and both modals so the merge cannot hide a warning
// behind a refresh dialog or let Escape leave a pending destructive action.
const openDetails = async (props = {}) => {
  await act(async () => { render(<GameDetailPage game={{
    record_id: 1, title: 'Dialog test', versions: [],
  }} {...props} />) })
}

test('partial media failures keep the fork warning in the in-app dialog', async () => {
  const nativeAlert = vi.spyOn(window, 'alert').mockImplementation(() => {})
  const onRefresh = vi.fn()
  await openDetails({ onRefresh })
  fireEvent.click(screen.getByTitle('Refresh Media'))
  fireEvent.click(screen.getByRole('button', { name: 'Refresh', exact: true }))
  expect((await screen.findByText(/Media refresh completed with 2 failed image/)).textContent)
    .toContain('CDN timed out')
  expect(nativeAlert).not.toHaveBeenCalled()
  expect(window.electronAPI.refreshGameMedia).toHaveBeenCalledWith(1, { mode: 'missing' })
  expect(onRefresh).toHaveBeenCalledWith(1)
  expect(screen.queryByRole('heading', { name: 'Refresh Media' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'OK' }))
  expect(screen.queryByText(/Media refresh completed/)).toBeNull()
})

test('the first Escape closes the remove confirmation and the next leaves details', async () => {
  const onBack = vi.fn()
  await openDetails({ onBack })
  fireEvent.click(screen.getByTitle('Remove Title from Library'))
  expect(screen.getByRole('heading', { name: 'Remove title from library' })).toBeTruthy()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(onBack).not.toHaveBeenCalled()
  expect(screen.queryByRole('heading', { name: 'Remove title from library' })).toBeNull()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(onBack).toHaveBeenCalledOnce()
})

const chapterTwo = {
  version_id: 7, version: 'Chapter 2',
  game_path: 'D:/library/chapter2', exec_path: 'D:/library/chapter2/Game.exe', isInstalled: true,
}
const sideStory = {
  version_id: 8, version: 'Side Story - Extra Credit',
  game_path: 'D:/library/extra-credit', exec_path: 'D:/library/extra-credit/Game.exe', isInstalled: true,
}
const missingChapter = {
  version_id: 9, version: 'Chapter 1',
  game_path: 'D:/library/chapter1', exec_path: 'D:/library/chapter1/Game.exe', isInstalled: false,
}
const unconfiguredChapter = {
  version_id: 10, version: 'Chapter 3',
  game_path: 'D:/library/chapter3', exec_path: '', isInstalled: true,
}

test('Play lists playable builds and opens the chosen build directly', async () => {
  await openDetails({ game: {
    record_id: 41, title: 'Forbidden Thoughts', selected_version_id: 10,
    versions: [chapterTwo, sideStory, missingChapter, unconfiguredChapter],
  } })
  fireEvent.click(screen.getByRole('button', { name: 'PLAY' }))
  const picker = screen.getByRole('dialog', { name: 'Choose a version to play' })
  expect(window.electronAPI.launchGame).not.toHaveBeenCalled()
  expect(within(picker).getByRole('button', { name: 'Chapter 2' })).toBeTruthy()
  expect(within(picker).queryByRole('button', { name: 'Chapter 1' })).toBeNull()
  expect(within(picker).queryByRole('button', { name: 'Chapter 3' })).toBeNull()
  fireEvent.click(within(picker).getByRole('button', { name: 'Side Story - Extra Credit' }))
  await waitFor(() => expect(window.electronAPI.launchGame).toHaveBeenCalledExactlyOnceWith({
    recordId: 41, versionId: 8, version: 'Side Story - Extra Credit',
  }))
  expect(window.electronAPI.setSelectedGameVersion).toHaveBeenCalledWith(41, 8)
  expect(screen.queryByRole('dialog', { name: 'Choose a version to play' })).toBeNull()
})

test('Play opens the only playable build directly', async () => {
  await openDetails({ game: {
    record_id: 41, title: 'Forbidden Thoughts', selected_version_id: 10, versions: [chapterTwo, missingChapter, unconfiguredChapter],
  } })
  fireEvent.click(screen.getByRole('button', { name: 'PLAY' }))
  await waitFor(() => expect(window.electronAPI.launchGame).toHaveBeenCalledExactlyOnceWith({
    recordId: 41, versionId: 7, version: 'Chapter 2',
  }))
  expect(screen.queryByRole('dialog', { name: 'Choose a version to play' })).toBeNull()
})

test('Escape dismisses the Play chooser before leaving the detail page', async () => {
  const onBack = vi.fn()
  await openDetails({ onBack, game: {
    record_id: 41, title: 'Forbidden Thoughts', versions: [chapterTwo, sideStory],
  } })
  const play = screen.getByRole('button', { name: 'PLAY' })
  play.focus()
  fireEvent.click(play)
  const picker = screen.getByRole('dialog', { name: 'Choose a version to play' })
  const [firstChoice] = within(picker).getAllByRole('button')
  const cancel = within(picker).getByRole('button', { name: 'Cancel' })
  expect(document.activeElement).toBe(picker)
  fireEvent.keyDown(picker, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(cancel)
  fireEvent.keyDown(cancel, { key: 'Tab' })
  expect(document.activeElement).toBe(firstChoice)
  fireEvent.keyDown(firstChoice, { key: 'Escape' })
  expect(document.activeElement).toBe(play)
  expect(screen.queryByRole('dialog', { name: 'Choose a version to play' })).toBeNull()
  expect(onBack).not.toHaveBeenCalled()
  expect(window.electronAPI.launchGame).not.toHaveBeenCalled()
})

test('a launch from elsewhere closes the Play chooser without reopening on exit', async () => {
  await openDetails({ game: {
    record_id: 41, title: 'Forbidden Thoughts', versions: [chapterTwo, sideStory],
  } })
  fireEvent.click(screen.getByRole('button', { name: 'PLAY' }))
  expect(screen.getByRole('dialog', { name: 'Choose a version to play' })).toBeTruthy()
  const runState = window.electronAPI.onGameRunState.mock.calls[0][0]
  act(() => runState({ recordId: 41, running: true }))
  expect(screen.queryByRole('dialog', { name: 'Choose a version to play' })).toBeNull()
  act(() => runState({ recordId: 41, running: false }))
  expect(screen.queryByRole('dialog', { name: 'Choose a version to play' })).toBeNull()
})

test('the Play chooser distinguishes versions with the same label by folder', async () => {
  await openDetails({ game: {
    record_id: 41, title: 'Forbidden Thoughts', versions: [
      chapterTwo, { ...sideStory, version: 'Chapter 2' },
    ],
  } })
  fireEvent.click(screen.getByRole('button', { name: 'PLAY' }))
  const picker = screen.getByRole('dialog', { name: 'Choose a version to play' })
  fireEvent.click(within(picker).getByRole('button', { name: /D:\/library\/extra-credit/ }))
  await waitFor(() => expect(window.electronAPI.launchGame).toHaveBeenCalledExactlyOnceWith({
    recordId: 41, versionId: 8, version: 'Chapter 2',
  }))
})

test('an uninstalled Steam version still has an install action when a local build can play', async () => {
  await openDetails({ game: {
    record_id: 41, title: 'Mixed game', selected_version_id: 11, steam_id: 900,
    versions: [chapterTwo, {
      version_id: 11, version: 'Steam Season 2', source: 'steam', source_app_id: '901', isInstalled: false,
    }],
  } })
  expect(screen.getByRole('button', { name: 'PLAY' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'More install options' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Install Selected Steam Version' }))
  await waitFor(() => expect(window.electronAPI.openExternalUrl).toHaveBeenCalledWith('steam://install/901'))
})
