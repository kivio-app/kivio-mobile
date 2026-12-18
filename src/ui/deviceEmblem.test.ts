import assert from 'node:assert/strict'
import test from 'node:test'
import { DEVICE_PALETTE, resolveDeviceVisual } from './deviceEmblemModel'

test('resolveDeviceVisual is deterministic and avoids collisions across up to 8 devices', () => {
  const first = resolveDeviceVisual('env-macbook-pro')
  const second = resolveDeviceVisual('env-macbook-pro')
  assert.deepEqual(first, second)
  assert.ok(DEVICE_PALETTE.includes(first.color as (typeof DEVICE_PALETTE)[number]))

  const ids = [
    'env-alpha',
    'env-beta',
    'env-gamma',
    'env-delta',
    'env-epsilon',
    'env-zeta',
    'env-eta',
    'env-theta',
  ]
  const visuals = ids.map((id) => resolveDeviceVisual(id, ids))
  const uniqueColors = new Set(visuals.map((v) => v.color))
  const uniquePatterns = new Set(visuals.map((v) => v.pattern))
  assert.equal(uniqueColors.size, ids.length)
  assert.equal(uniquePatterns.size, ids.length)
})
