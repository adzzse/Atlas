// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import PreviewLightbox from '../src/components/detail/page/PreviewLightbox.jsx'
import { buildGameContextMenu } from '../src/components/library/gameContextMenu.js'

afterEach(() => {
  cleanup()
  delete window.electronAPI
})

test('the lightbox opens actions for the loaded preview and preserves its click handlers', () => {
  const showContextMenu = vi.fn().mockResolvedValue(undefined)
  window.electronAPI = { showContextMenu }
  const onClose = vi.fn()
  const url = 'https://example.com/art.png?size=large'
  render(<PreviewLightbox previews={[url]} lightboxIndex={0} onClose={onClose} />)

  const image = screen.getByRole('img', { name: 'Preview 1' })
  fireEvent.contextMenu(image)
  expect(showContextMenu).not.toHaveBeenCalled()

  Object.defineProperty(image, 'naturalWidth', { value: 600 })
  Object.defineProperty(image, 'complete', { value: true })
  fireEvent.contextMenu(image)
  expect(showContextMenu.mock.calls[0]?.[0].map(({ label }) => label)).toEqual([
    'Copy Image', 'Copy Image URL', 'Open Image in Browser',
  ])
  expect(showContextMenu.mock.calls[0][0][0].data.src).toBe(url)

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
