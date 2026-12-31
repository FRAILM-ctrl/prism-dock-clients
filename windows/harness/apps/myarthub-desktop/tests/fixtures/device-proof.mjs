import { createHash, createPublicKey, verify } from 'node:crypto'
import assert from 'node:assert/strict'

const decode = value => JSON.parse(Buffer.from(value, 'base64url'))
const hash = value => createHash('sha256').update(value).digest('base64url')

/** Check what the gateway actually sees, independently of the desktop signer. */
export function inspectProof(proof) {
  const [header, payload, signature] = proof.split('.')
  const { jwk, alg, typ } = decode(header)
  assert.equal(alg, 'EdDSA')
  assert.equal(typ, 'dpop+jwt')
  assert.deepEqual(Object.keys(jwk).sort(), ['crv','kty','x'])
  const key = createPublicKey({ format: 'jwk', key: jwk })
  assert.ok(verify(null, Buffer.from(header+'.'+payload), key, Buffer.from(signature, 'base64url')))
  const id = hash(JSON.stringify({ crv:jwk.crv, kty:jwk.kty, x:jwk.x }))
  return { id, ...decode(payload) }
}
