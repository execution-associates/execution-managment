import assert from 'node:assert/strict'
function origin(value) {
  const url = URL.parse(value)
  assert(
    url && url.protocol === 'https:' && !url.username && !url.password && url.href === url.origin + '/',
    'Supply two bare HTTPS origins, CRM first, website second.',
  )
  return url.origin
}

export async function verifyDomains(crmUrl, publicUrl, request = fetch) {
  const crm = origin(crmUrl),
    site = origin(publicUrl)
  assert.notEqual(crm, site, 'Use distinct origins.')
  async function check(host, path, status) {
    const response = await request(host + path, { redirect: 'manual', signal: AbortSignal.timeout(12000) })
    assert.equal(
      response.status,
      status,
      host + path + ' returned ' + response.status + ' instead of ' + status,
    )
    return response
  }
  const html = await (await check(crm, '/', 200)).text()
  const asset = html.match(/src=["'](\/assets\/[\w.-]+\.js)["']/)?.[1]
  assert(asset, 'Unable to identify a built CRM script. Check the CRM hostname.')
  await (await check(crm, asset, 200)).body?.cancel()
  for (const path of [asset, '/index.html', '/api/workspace', '/mcp'])
    await (await check(site, path, 404)).body?.cancel()
  await (await check(site, '/', 200)).body?.cancel()
}
if (import.meta.main) {
  verifyDomains(process.argv[2], process.argv[3])
    .then(() => console.log('Public homepage is up. CRM assets, workspace and MCP are isolated.'))
    .catch((error) => {
      console.error(error.message)
      process.exitCode = 1
    })
}
