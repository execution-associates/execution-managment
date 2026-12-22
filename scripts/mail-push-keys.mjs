import { generateKeyPairSync } from 'node:crypto'
import { writeFileSync } from 'node:fs'
const path = process.argv[2]
if (!path) throw new Error('Supply a new private file path outside your checkout.')
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const { x, y, d } = privateKey.export({ format: 'jwk' })
const pub = Buffer.concat([Buffer.of(4), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]).toString(
  'base64url',
)
writeFileSync(path, 'VAPID_PUBLIC_KEY=' + pub + '\nVAPID_PRIVATE_KEY=' + d + '\n', {
  mode: 0o600,
  flag: 'wx',
})
