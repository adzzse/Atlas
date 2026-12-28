// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import ActionBar from '../src/components/detail/page/ActionBar.jsx'

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

// Give the bar every kind of action so an absent button proves the default
// visibility policy, independent of a game's source or installation state.
const renderToolbar = (props = {}) => render(
  <ActionBar
    game={{ title: 'Example game', siteUrl: 'https://example.test' }}
    actionVersion={{ version: 'v2.0', game_path: '/test/v2' }}
    canLaunch
    launchState="idle"
    canManageFavorite
    onToggleFavorite={() => {}}
    onOpenWebsite={() => {}}
    onOpenFolder={() => {}}
    onOpenProperties={() => {}}
    onRefreshMedia={() => {}}
    onOpenSteam={() => {}}
    onUninstall={() => {}}
    onRemoveTitle={() => {}}
    onDeleteTitle={() => {}}
    onToggleEditLayout={() => {}}
    {...props}
  />,
)

// Both the shortcuts and their overflow equivalents must stay discoverable.
const more = () => screen.getByRole('button', { name: 'More game actions' })
const openMenu = () => {
  fireEvent.click(more())
  return within(screen.getByRole('menu'))
}
const customize = () => {
  fireEvent.click(openMenu().getByRole('menuitem', { name: 'Customize toolbar' }))
  return within(screen.getByRole('dialog', { name: 'Customize toolbar' }))
}

test('the toolbar exposes the three shortcuts and groups less common actions in the menu', () => {
  const refresh = vi.fn()
  renderToolbar({ onRefreshMedia: refresh })
  expect(screen.getByRole('button', { name: 'Add to Favorites' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Website' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Open Game Folder' })).toBeTruthy()
  for (const name of ['Refresh Media', 'Open in Steam', 'Uninstall game files', 'Delete Files and Move to Wishlist', 'Edit panel layout']) {
    expect(screen.queryByRole('button', { name })).toBeNull()
  }
  const menu = openMenu()
  expect(menu.getByRole('menuitem', { name: 'Edit panel layout' })).toBeTruthy()
  expect(menu.getByRole('menuitem', { name: 'Delete Files and Move to Wishlist' })).toBeTruthy()
  fireEvent.click(menu.getByRole('menuitem', { name: 'Refresh Media' }))
  expect(refresh).toHaveBeenCalledOnce()
})

test('visibility can be saved across visits, and hidden shortcuts still work from the menu', () => {
  const favorite = vi.fn()
  const first = renderToolbar()
  const editor = customize()
  for (const name of ['Favorite', 'Website', 'Open Game Folder', 'Refresh Media']) {
    fireEvent.click(editor.getByRole('checkbox', { name }))
  }
  fireEvent.click(editor.getByRole('button', { name: 'Save' }))
  first.unmount()
  renderToolbar({ onToggleFavorite: favorite })

  expect(screen.getByRole('button', { name: 'Refresh Media' })).toBeTruthy()
  for (const name of ['Add to Favorites', 'Website', 'Open Game Folder']) {
    expect(screen.queryByRole('button', { name })).toBeNull()
  }
  fireEvent.click(openMenu().getByRole('menuitem', { name: 'Add to Favorites' }))
  expect(favorite).toHaveBeenCalledOnce()

  const reset = customize()
  fireEvent.click(reset.getByRole('button', { name: 'Reset to defaults' }))
  fireEvent.click(reset.getByRole('button', { name: 'Save' }))
  expect(screen.getByRole('button', { name: 'Website' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Refresh Media' })).toBeNull()
})

test('the editor discards changes on cancel and returns focus to the menu button', () => {
  renderToolbar()
  const editor = customize()
  fireEvent.click(editor.getByRole('checkbox', { name: 'Favorite' }))
  fireEvent.click(editor.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('button', { name: 'Add to Favorites' })).toBeTruthy()
  expect(document.activeElement).toBe(more())
})

test('the anchored menu closes on Escape or a second click on its trigger', () => {
  renderToolbar()
  const menu = openMenu()
  expect(document.activeElement).toBe(menu.getByRole('menuitem', { name: 'Properties' }))
  fireEvent.keyDown(document.activeElement, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(document.activeElement).toBe(more())

  openMenu()
  fireEvent.pointerDown(more())
  fireEvent.click(more())
  expect(screen.queryByRole('menu')).toBeNull()
})
