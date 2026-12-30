import { describe, expect, it, vi } from 'vitest'
import { filterWebsitePages, websitePages } from './WebsiteHome'

vi.mock('./Marketplace', () => ({ AgentLinks: () => null }))

const host = 'https://example.com'
const publishedAt = '2026-12-30T00:00:00Z'
const home = { publicUrl: host + '/', publishedAt, draft: null, hasUnpublishedChanges: true }
const campaign = { id: 'spring', headline: 'Spring sale', publishedAt: null, leads: 3, pending: 1 }
const listing = { home: home.publicUrl, pages: [campaign] }

describe('website pages', () => {
  it('uses the published CRM homepage and campaign drafts when there is no hosted bundle', () => {
    expect(websitePages({ home, listing, hosted: [], errors: [] }, false)).toEqual([
      { slug: '', title: 'Homepage', path: '/', url: host + '/', status: 'Live · Draft changes' },
      {
        slug: 'spring',
        title: 'Spring sale',
        path: '/landing/spring',
        status: 'Draft',
        inquiries: 3,
        pending: 1,
      },
    ])
  })

  it('uses one hosted homepage and retains original asset paths for the editor', () => {
    const pages = websitePages(
      {
        home,
        listing,
        hosted: [
          { path: '/index.html', url: host + '/', edited: true, draft: true },
          {
            path: '/café/our-team/index.html',
            url: host + '/caf%C3%A9/our-team/',
            edited: false,
            draft: false,
          },
        ],
        errors: [],
      },
      false,
    )
    expect(pages).toEqual([
      { asset: '/index.html', title: 'Homepage', path: '/', url: host + '/', status: 'Live · Draft changes' },
      {
        asset: '/café/our-team/index.html',
        title: 'Our team',
        path: '/café/our-team/',
        url: host + '/caf%C3%A9/our-team/',
        status: 'Live',
      },
      {
        slug: 'spring',
        title: 'Spring sale',
        path: '/landing/spring',
        status: 'Draft',
        inquiries: 3,
        pending: 1,
      },
    ])
    expect(filterWebsitePages(pages, ' CAFÉ ')).toEqual([pages[1]])
    expect(filterWebsitePages(pages, 'spring sale')).toEqual([pages[2]])
    expect(filterWebsitePages(pages, 'draft')).toEqual([pages[0], pages[2]])
  })

  it('shows an editable homepage early in setup and in local sample mode', () => {
    expect(websitePages(undefined, false)).toEqual([
      { slug: '', title: 'Homepage', path: '/site', status: 'Draft' },
    ])
    expect(websitePages(undefined, true)).toEqual([
      { slug: '', title: 'Homepage', path: '/site', status: 'Sample' },
    ])
  })
})
