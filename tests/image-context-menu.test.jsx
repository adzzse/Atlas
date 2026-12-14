// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { ContextMenuProvider } from '../src/components/ui/ContextMenuProvider.jsx'
import PreviewLightbox from '../src/components/detail/page/PreviewLightbox.jsx'
import { buildGameContextMenu } from '../src/components/library/gameContextMenu.js'

afterEach(() => {
  cleanup()
  delete window.electronAPI
})


// The lightbox stays open while the app menu owns Escape and arrow keys.
test('the lightbox opens the themed menu for a loaded preview and dispatches the chosen image action', () => {
  const runContextAction = vi.fn().mockResolvedValue({ success: true })
  window.electronAPI = { runContextAction }
  const onClose = vi.fn()
  const onNext = vi.fn()
  const url = 'https://example.com/art.png?size=large'
  render(
    <ContextMenuProvider>
      <PreviewLightbox previews={[url, url + '&other=1']} lightboxIndex={0} onClose={onClose} onNext={onNext} />
    </ContextMenuProvider>,
  )

  const image = screen.getByRole('img', { name: 'Preview 1' })
  fireEvent.contextMenu(image)
  expect(screen.queryByRole('menu')).toBeNull()

  Object.defineProperty(image, 'naturalWidth', { value: 600 })
  Object.defineProperty(image, 'complete', { value: true })
  fireEvent.contextMenu(image)
  expect(within(screen.getByRole('menu')).getAllByRole('button').map((item) => item.textContent)).toEqual([
    'Copy Image', 'Copy Image URL', 'Open Image in Browser',
  ])

  fireEvent.keyDown(image, { key: 'ArrowRight' })
  expect(onNext).not.toHaveBeenCalled()
  fireEvent.keyDown(image, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(onClose).not.toHaveBeenCalled()

  fireEvent.contextMenu(image)
  fireEvent.click(screen.getByRole('button', { name: 'Copy Image URL' }))
  expect(runContextAction).toHaveBeenCalledWith({ action: 'imageContext', operation: 'copyLocation', src: url })
  expect(screen.queryByRole('menu')).toBeNull()

  fireEvent.click(image)
  expect(onClose).not.toHaveBeenCalled()
})

test('the game menu adds image actions for the displayed art without changing tree menus', () => {
  const banner = 'https://example.com/banner.webp'
  const visiblePreview = 'atlas-media://local/C%3A%2FAtlas%2Fdata%2Fimages%2Fpreview.webp'
  const game = { record_id: 1, banner_url: banner }
  const items = buildGameContextMenu({ game, imageSrc: visiblePreview })
  const imageActions = items.find(({ label }) => label === 'Image')?.submenu
  expect(imageActions?.map(({ label }) => label)).toEqual([
    'Copy Image', 'Copy File Path', 'Show in Folder',
  ])
  expect(imageActions?.every(({ data }) => data.src === visiblePreview)).toBe(true)
  expect(buildGameContextMenu({ game }).some(({ label }) => label === 'Image')).toBe(false)
})
