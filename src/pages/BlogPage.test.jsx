import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { BlogPage } from './BlogPage.jsx'
import { LanguageProvider } from '../i18n/LanguageProvider.jsx'

afterEach(() => vi.unstubAllGlobals())

const article = (title) => [...document.querySelectorAll('.changelog-post')]
  .find((post) => post.querySelector('h2').textContent === title)

describe('BlogPage', () => {
  it.each([
    ['en', 'What’s new in', 'en'],
    ['sv', 'Nyheter i', 'sv'],
  ])('shows %s release notes, falling back to English for older posts', (lang, heading, newLang) => {
    vi.stubGlobal('localStorage', { getItem: vi.fn(() => null), setItem: vi.fn() })
    render(<MemoryRouter initialEntries={[`/blog?lang=${lang}`]}>
      <LanguageProvider><BlogPage /></LanguageProvider>
    </MemoryRouter>)

    const latest = article('Pär v0.1.9-beta.2026123103').querySelector('.prose')
    expect(latest.getAttribute('lang')).toBe(newLang)
    expect(latest.textContent).toContain(heading)

    const older = article('Pär v0.1.9-beta.2026100801').querySelector('.prose')
    expect(older.getAttribute('lang')).toBe('en')
    expect(older.textContent).toContain('What’s new in')
  })
})
