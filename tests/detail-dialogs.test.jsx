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
    openGameFolder: vi.fn(async () => ({ success: true })),
    setSelectedGameVersion: vi.fn(async () => ({ success: true })),
    deleteFolderRecursive: vi.fn(async () => ({ success: true })),
    deleteTitle: vi.fn(async () => ({ success: true })),
    setGamePlaystate: vi.fn(async () => ({ success: true })),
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

// Hidden commands should still reach the same confirmations and callbacks.
const chooseToolbarAction = (name) => {
  fireEvent.click(screen.getByRole('button', { name: 'More game actions' }))
  fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name }))
}

test('panel editing opens from the menu and closes from the panel grid', async () => {
  await openDetails()
  expect(screen.queryByText(/Changes save automatically/)).toBeNull()
  expect(screen.queryByTitle('Edit panel layout')).toBeNull()
  chooseToolbarAction('Edit panel layout')
  expect(screen.getByText(/Changes save automatically/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  expect(screen.queryByText(/Changes save automatically/)).toBeNull()
})

test('partial media failures keep the fork warning in the in-app dialog', async () => {
  const nativeAlert = vi.spyOn(window, 'alert').mockImplementation(() => {})
  const onRefresh = vi.fn()
  await openDetails({ onRefresh })
  chooseToolbarAction('Refresh Media')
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
  chooseToolbarAction('Delete Files and Move to Wishlist')
  expect(screen.getByRole('heading', { name: 'Delete files and move to Wishlist' })).toBeTruthy()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(onBack).not.toHaveBeenCalled()
  expect(screen.queryByRole('heading', { name: 'Delete files and move to Wishlist' })).toBeNull()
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

test('Open Game Folder uses the exact version shown in the action bar', async () => {
  await openDetails({ game: {
    record_id: 41, title: 'Mixed game', selected_version_id: 10,
    versions: [chapterTwo, unconfiguredChapter],
  } })
  // Play is available for only one version, so the bar displays that version.
  fireEvent.click(screen.getByRole('button', { name: 'Open Game Folder' }))
  expect(window.electronAPI.openGameFolder).toHaveBeenCalledExactlyOnceWith({
    recordId: 41, versionId: 7, version: 'Chapter 2',
  })
  expect(window.electronAPI.setSelectedGameVersion).not.toHaveBeenCalled()
})

test('Open Game Folder follows the selected build when multiple builds can play', async () => {
  await openDetails({ game: {
    record_id: 41, title: 'Multiple builds', selected_version_id: 8,
    versions: [chapterTwo, { ...sideStory, version: 'Chapter 2' }],
  } })
  fireEvent.click(screen.getByRole('button', { name: 'Open Game Folder' }))
  expect(window.electronAPI.openGameFolder).toHaveBeenCalledExactlyOnceWith({
    recordId: 41, versionId: 8, version: 'Chapter 2',
  })
})

test('a missing displayed version has a disabled folder shortcut', async () => {
  await openDetails({ game: { record_id: 41, title: 'Missing game', versions: [missingChapter] } })
  const button = screen.getByRole('button', { name: 'Open Game Folder' })
  expect(button.disabled).toBe(true)
  fireEvent.click(button)
  expect(window.electronAPI.openGameFolder).not.toHaveBeenCalled()
})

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

test('Uninstall warns which files are deleted and can mark the retained title Finished', async () => {
  const onRefresh = vi.fn()
  await openDetails({ onRefresh, game: {
    record_id: 41, title: 'Forbidden Thoughts', versions: [chapterTwo, missingChapter],
  } })
  chooseToolbarAction('Uninstall game files')
  const warning = screen.getByRole('dialog', { name: 'Uninstall game files' })
  expect(within(warning).getByText(chapterTwo.game_path)).toBeTruthy()
  expect(within(warning).getByText(/keeps this game in your Library/)).toBeTruthy()
  expect(within(warning).getByText(/save files and mods/)).toBeTruthy()
  expect(window.electronAPI.deleteFolderRecursive).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(window.electronAPI.deleteFolderRecursive).not.toHaveBeenCalled()
  expect(window.electronAPI.setGamePlaystate).not.toHaveBeenCalled()

  chooseToolbarAction('Uninstall game files')
  const finish = screen.getByRole('checkbox', { name: 'Mark this game as Finished' })
  expect(finish.checked).toBe(false)
  fireEvent.click(finish)
  fireEvent.click(screen.getByRole('button', { name: 'Delete Files' }))
  await waitFor(() => expect(onRefresh).toHaveBeenCalledWith(41))
  expect(window.electronAPI.deleteFolderRecursive).toHaveBeenCalledExactlyOnceWith({
    recordId: 41, folderPath: chapterTwo.game_path,
  })
  expect(window.electronAPI.setGamePlaystate).toHaveBeenCalledExactlyOnceWith(41, 'finished')
  expect(window.electronAPI.deleteTitle).not.toHaveBeenCalled()
  expect(screen.queryByRole('heading', { name: 'Uninstall game files' })).toBeNull()
})

test('Uninstall offers only installed local builds and deletes only the chosen folder', async () => {
  const onRefresh = vi.fn()
  await openDetails({ onRefresh, game: {
    record_id: 41, title: 'Mixed game', playstate: 'finished', steam_id: 900,
    versions: [
      chapterTwo, sideStory, missingChapter,
      { version_id: 11, version: 'Steam Season', source: 'steam', source_app_id: '901', isInstalled: true, game_path: 'D:/Steam/steamapps/common/Season' },
      { version_id: 12, version: 'GOG build', source: 'gog', source_app_id: '902', isInstalled: true, game_path: 'D:/GOG/Season' },
    ],
  } })
  chooseToolbarAction('Uninstall game files')
  const picker = screen.getByRole('dialog', { name: 'Choose a version to uninstall' })
  expect(within(picker).getAllByRole('button')).toHaveLength(3)
  expect(within(picker).getByRole('button', { name: /Chapter 2/ })).toBeTruthy()
  fireEvent.click(within(picker).getByRole('button', { name: /Side Story/ }))
  expect(window.electronAPI.deleteFolderRecursive).not.toHaveBeenCalled()
  expect(screen.queryByRole('checkbox', { name: 'Mark this game as Finished' })).toBeNull()
  const warning = screen.getByRole('dialog', { name: 'Uninstall game files' })
  expect(within(warning).getByText(sideStory.game_path)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Delete Files' }))
  await waitFor(() => expect(onRefresh).toHaveBeenCalledWith(41))
  expect(window.electronAPI.deleteFolderRecursive).toHaveBeenCalledExactlyOnceWith({
    recordId: 41, folderPath: sideStory.game_path,
  })
  expect(window.electronAPI.setGamePlaystate).not.toHaveBeenCalled()
})

test('a failed uninstall reports the error and skips marking the title Finished', async () => {
  window.electronAPI.deleteFolderRecursive.mockResolvedValue({ success: false, error: 'Folder is in use' })
  await openDetails({ game: { record_id: 41, title: 'Forbidden Thoughts', versions: [chapterTwo] } })
  chooseToolbarAction('Uninstall game files')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Mark this game as Finished' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete Files' }))
  expect(await screen.findByText('Folder is in use')).toBeTruthy()
  expect(window.electronAPI.setGamePlaystate).not.toHaveBeenCalled()
  expect(window.electronAPI.deleteTitle).not.toHaveBeenCalled()
})

test('the Install menu adds a catalog title without choosing files or downloading', async () => {
  const onRefresh = vi.fn()
  window.electronAPI.addCatalogToLibrary = vi.fn(async () => ({ success: true, recordId: 42 }))
  await openDetails({ game: { record_id: 'catalog:17', title: 'Catalog game', versions: [], isCatalogEntry: true }, onRefresh })
  fireEvent.click(screen.getByRole('button', { name: 'More install options' }))
  fireEvent.click(screen.getByRole('menuitem', { name: /Add to Library \(Uninstalled\)/ }))
  await waitFor(() => expect(onRefresh).toHaveBeenCalledWith(42, { catalogRecordId: 'catalog:17' }))
  expect(window.electronAPI.addCatalogToLibrary).toHaveBeenCalledExactlyOnceWith('catalog:17')
})

test('the Install menu does not offer to re-add a catalog title already in the Library', async () => {
  window.electronAPI.addCatalogToLibrary = vi.fn()
  await openDetails({ game: { record_id: 'catalog:17', local_record_id: 42, title: 'Catalog game', versions: [], isCatalogEntry: true } })
  fireEvent.click(screen.getByRole('button', { name: 'More install options' }))
  expect(screen.queryByRole('menuitem', { name: /Add to Library/ })).toBeNull()
})
