// @vitest-environment jsdom
import { test, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'

import ActionBar from '../src/components/detail/page/ActionBar.jsx'

// Browse keeps Wishlist in the bar and offers Blacklist from the game actions menu.

afterEach(cleanup)

const BROWSE_GAME = { title: 'Browse Game', f95_id: 321, isCatalogEntry: true }

const renderBar = (props = {}) =>
  render(
    <ActionBar
      game={BROWSE_GAME}
      canLaunch={false}
      canInstallFromDetail={false}
      canManageLocalTitle={false}
      canManageWishlist={true}
      launchState="idle"
      onLaunch={() => {}}
      onToggleWishlist={() => {}}
      {...props}
    />,
  )

// Check the default overflow path without pinning a destructive action.
const openMore = () => {
  fireEvent.click(screen.getByRole('button', { name: 'More game actions' }))
  return within(screen.getByRole('menu'))
}

test('a Browse title offers Blacklist under more actions and routes the click', () => {
  const onBlacklist = vi.fn()
  renderBar({ canBlacklist: true, onBlacklist })

  expect(screen.getByText('Add to Wishlist')).toBeTruthy()
  fireEvent.click(openMore().getByRole('menuitem', { name: 'Blacklist' }))
  expect(onBlacklist).toHaveBeenCalledTimes(1)
})

test('no Blacklist button when the page says the title cannot be blacklisted', () => {
  renderBar({ canBlacklist: false, onBlacklist: vi.fn() })
  expect(openMore().queryByRole('menuitem', { name: 'Blacklist' })).toBeNull()
})

test('the button is disabled while the write is in flight', () => {
  const onBlacklist = vi.fn()
  renderBar({ canBlacklist: true, blacklistBusy: true, onBlacklist })
  const button = openMore().getByRole('menuitem', { name: 'Blacklist' })
  expect(button.disabled).toBe(true)
  fireEvent.click(button)
  expect(onBlacklist).not.toHaveBeenCalled()
})
