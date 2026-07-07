// Pure decisions for scripts/dev.mjs: parse `tailscale status --json` output
// and build the served URL. No subprocess or fs access, so dev-tailscale.test.mjs
// can cover every branch with plain strings.

export function evaluateTailscaleStatus(statusJsonText) {
  let status
  try {
    status = JSON.parse(statusJsonText)
  } catch {
    return { usable: false, reason: 'unparseable `tailscale status --json` output' }
  }
  if (typeof status !== 'object' || status === null) {
    return { usable: false, reason: 'unexpected `tailscale status --json` output' }
  }
  if (status.BackendState !== 'Running') {
    return {
      usable: false,
      reason: `backend state is "${status.BackendState ?? 'unknown'}", not Running (logged out or stopped?)`,
    }
  }
  const dnsName =
    typeof status.Self?.DNSName === 'string'
      ? status.Self.DNSName.replace(/\.$/, '') // MagicDNS names come back FQDN-style with a trailing dot
      : ''
  if (dnsName === '') {
    return { usable: false, reason: 'status has no Self.DNSName (MagicDNS disabled?)' }
  }
  return { usable: true, dnsName }
}

export function tailscaleAppUrl(dnsName) {
  return `https://${dnsName}/`
}
