import { describe, expect, it } from 'vitest'
import { checkoutLinkUsable, type Payment } from '../src/model'

describe('checkout link availability', () => {
  const now = Date.parse('2026-12-18T12:00:00Z')
  const pending: Payment = {
    id: 'cs_test_1',
    dealId: 'deal-1',
    amount: 25,
    status: 'pending',
    url: 'https://checkout.stripe.com/c/pay/cs_test_1',
    createdAt: '2026-12-18T00:00:00Z',
  }
  it('offers only fresh pending links', () => {
    expect(checkoutLinkUsable(pending, now)).toBe(true)
    expect(checkoutLinkUsable({ ...pending, createdAt: '2026-12-17T11:59:59Z' }, now)).toBe(false)
    expect(checkoutLinkUsable({ ...pending, createdAt: 'invalid' }, now)).toBe(false)
    expect(checkoutLinkUsable({ ...pending, url: '' }, now)).toBe(false)
    expect(checkoutLinkUsable({ ...pending, status: 'failed' }, now)).toBe(false)
    expect(checkoutLinkUsable({ ...pending, status: 'paid' }, now)).toBe(false)
  })
})
