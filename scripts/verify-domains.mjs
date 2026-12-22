import assert from 'node:assert/strict'
function origin(value) {
  const url = URL.parse(value)
  assert(
    url && url.protocol === 'https:' && !url.username && !url.password && url.href === url.origin + '/',
    'Supply two bare HTTPS origins, CRM first, website second.',
  )
  return url.origin
}

export async function verifyDomains(crmUrl, publicUrl, request = fetch, { allowExternalMcp = false } = {}) {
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
  const index = await request(site + '/index.html', {
    redirect: 'manual',
    signal: AbortSignal.timeout(12000),
  })
  assert(
    index.status === 404 ||
      ([301, 308].includes(index.status) && new URL(index.headers.get('Location'), site).href === site + '/'),
    'Unexpected website index response.',
  )
  await index.body?.cancel()
  for (const path of [asset, '/api/workspace', ...(allowExternalMcp ? [] : ['/mcp'])])
    await (await check(site, path, 404)).body?.cancel()
  await (await check(site, '/', 200)).body?.cancel()
}
if (import.meta.main) {
  const allowExternalMcp = process.argv[4] === '--allow-external-mcp'
  assert(process.argv.length === (allowExternalMcp ? 5 : 4), 'Optional flag: --allow-external-mcp')
  verifyDomains(process.argv[2], process.argv[3], fetch, { allowExternalMcp })
    .then(() =>
      console.log(
        allowExternalMcp
          ? 'Public homepage is up. CRM assets and workspace isolated. External MCP skipped.'
          : 'Public homepage is up. CRM assets, workspace and MCP are isolated.',
      ),
    )
    .catch((error) => {
      console.error(error.message)
      process.exitCode = 1
    })
}
