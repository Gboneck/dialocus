import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { evaluateTailscaleStatus, tailscaleAppUrl } from './dev-tailscale.mjs'

describe('evaluateTailscaleStatus', () => {
  it('is usable when the backend is Running, with the trailing dot stripped from DNSName', () => {
    const result = evaluateTailscaleStatus(
      JSON.stringify({
        BackendState: 'Running',
        Self: { DNSName: 'air.eagle-rainbow.ts.net.' },
      }),
    )
    assert.deepEqual(result, { usable: true, dnsName: 'air.eagle-rainbow.ts.net' })
  })

  it('keeps a DNSName that has no trailing dot as-is', () => {
    const result = evaluateTailscaleStatus(
      JSON.stringify({
        BackendState: 'Running',
        Self: { DNSName: 'air.eagle-rainbow.ts.net' },
      }),
    )
    assert.deepEqual(result, { usable: true, dnsName: 'air.eagle-rainbow.ts.net' })
  })

  it('is not usable when the backend is stopped, naming the state in the reason', () => {
    const result = evaluateTailscaleStatus(
      JSON.stringify({ BackendState: 'Stopped', Self: { DNSName: 'air.eagle-rainbow.ts.net.' } }),
    )
    assert.equal(result.usable, false)
    assert.match(result.reason, /Stopped/)
  })

  it('is not usable when the backend is NeedsLogin', () => {
    const result = evaluateTailscaleStatus(JSON.stringify({ BackendState: 'NeedsLogin' }))
    assert.equal(result.usable, false)
    assert.match(result.reason, /NeedsLogin/)
  })

  it('is not usable on malformed JSON', () => {
    const result = evaluateTailscaleStatus('not json {')
    assert.equal(result.usable, false)
    assert.match(result.reason, /unparseable/)
  })

  it('is not usable on empty output', () => {
    const result = evaluateTailscaleStatus('')
    assert.equal(result.usable, false)
    assert.match(result.reason, /unparseable/)
  })

  it('is not usable when the JSON is not an object', () => {
    const result = evaluateTailscaleStatus('null')
    assert.equal(result.usable, false)
    assert.match(result.reason, /unexpected/)
  })

  it('is not usable when Running but Self.DNSName is missing', () => {
    const result = evaluateTailscaleStatus(JSON.stringify({ BackendState: 'Running', Self: {} }))
    assert.equal(result.usable, false)
    assert.match(result.reason, /DNSName/)
  })
})

describe('tailscaleAppUrl', () => {
  it('builds the https URL from a dns name', () => {
    assert.equal(tailscaleAppUrl('air.eagle-rainbow.ts.net'), 'https://air.eagle-rainbow.ts.net/')
  })
})
