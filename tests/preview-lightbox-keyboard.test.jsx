// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

import PreviewLightbox from '../src/components/detail/page/PreviewLightbox.jsx'

afterEach(() => cleanup())

describe('PreviewLightbox keyboard navigation', () => {
  const openLightbox = () => {
    const onClose = vi.fn()
    const onPrev = vi.fn()
    const onNext = vi.fn()
    render(
      <PreviewLightbox
        previews={['a.png', 'b.png', 'c.png']}
        lightboxIndex={0}
        onClose={onClose}
        onPrev={onPrev}
        onNext={onNext}
      />,
    )
    return { onClose, onPrev, onNext }
  }

  it('renders nothing when closed', () => {
    render(
      <PreviewLightbox
        previews={['a.png']}
        lightboxIndex={null}
        onClose={vi.fn()}
        onPrev={vi.fn()}
        onNext={vi.fn()}
      />,
    )
    expect(screen.queryByRole('dialog', { name: 'Media preview' })).toBeNull()
  })

  it('calls onNext on ArrowRight while open', () => {
    const { onNext } = openLightbox()
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    expect(onNext).toHaveBeenCalledTimes(1)
  })

  it('calls onPrev on ArrowLeft while open', () => {
    const { onPrev } = openLightbox()
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    expect(onPrev).toHaveBeenCalledTimes(1)
  })

  it('uses A and D for the previous and next preview and consumes the bare shortcuts', () => {
    const { onPrev, onNext } = openLightbox()
    const appShortcut = vi.fn()
    const onAppKey = (event) => { if (!event.defaultPrevented) appShortcut(event.key) }
    window.addEventListener('keydown', onAppKey)
    try {
      fireEvent.keyDown(document.body, { key: 'a' })
      fireEvent.keyDown(document.body, { key: 'D' })
      expect(onPrev).toHaveBeenCalledOnce()
      expect(onNext).toHaveBeenCalledOnce()
      expect(appShortcut).not.toHaveBeenCalled()

      fireEvent.keyDown(document.body, { key: 'd', ctrlKey: true })
      const input = document.createElement('input')
      document.body.append(input)
      try {
        fireEvent.keyDown(input, { key: 'a' })
        expect(onPrev).toHaveBeenCalledOnce()
        expect(onNext).toHaveBeenCalledOnce()
        expect(appShortcut.mock.calls).toEqual([['d'], ['a']])
      } finally {
        input.remove()
      }
    } finally {
      window.removeEventListener('keydown', onAppKey)
    }
  })

  it('calls onClose on Escape while open', () => {
    const { onClose } = openLightbox()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not respond to keys when closed', () => {
    const onClose = vi.fn()
    const onPrev = vi.fn()
    const onNext = vi.fn()
    render(
      <PreviewLightbox
        previews={['a.png']}
        lightboxIndex={null}
        onClose={onClose}
        onPrev={onPrev}
        onNext={onNext}
      />,
    )
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onNext).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('removes its keyboard listener when unmounted while open', () => {
    // The document handler must release the keys when the viewer closes.
    const remove = vi.spyOn(document, 'removeEventListener')
    const { unmount } = render(
      <PreviewLightbox
        previews={['a.png']}
        lightboxIndex={0}
        onClose={vi.fn()}
        onPrev={vi.fn()}
        onNext={vi.fn()}
      />,
    )
    unmount()
    const removed = remove.mock.calls.map((call) => call[0])
    expect(removed).toContain('keydown')
    remove.mockRestore()
  })
})
