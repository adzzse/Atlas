// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import GameDetailPage from '../src/components/detail/GameDetailPage.jsx'

beforeEach(() => {
  window.electronAPI = {
    getPreviews: vi.fn(async () => []),
    getConfig: vi.fn(async () => ({})),
    onGameUpdated: vi.fn(() => () => {}),
    updateLinksGet: vi.fn(async () => ({ ok: true, changelog: 'v2.0\nFixed saves' })),
  }
})

afterEach(() => { cleanup(); delete window.electronAPI })

// Use the real About control so the test also guards when the request begins.
const renderGame = async (game) => {
  await act(async () => { render(<GameDetailPage game={{ record_id: 1, title: 'Example', versions: [], ...game }} />) })
  expect(window.electronAPI.updateLinksGet).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByTitle('About & Description')) })
}

test('About shows the changelog for the linked F95 thread', async () => {
  await renderGame({ f95_id: 42 })
  expect(window.electronAPI.updateLinksGet).toHaveBeenCalledWith({ threadId: 42 })
  expect(screen.getByText('Changelog')).toBeTruthy()
  expect(screen.getByText('v2.0 Fixed saves').textContent).toBe('v2.0\nFixed saves')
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
