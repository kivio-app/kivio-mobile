import assert from 'node:assert/strict'
import test from 'node:test'
import catalog from '../../modules/kivio-agent/android/src/main/resources/kivio-efforts.json'
import { bundledEfforts, installedBuild, mobileLicense, mobileReleases, modelLibrary, readPhoneUpdate, updateActions } from './phoneAboutInfo'

test('About reads installed Android build numbers without rounding or inventing a version', () => {
  assert.deepEqual(installedBuild('1.0.12 · 103'), { version: '1.0.12', build: '103' })
  assert.deepEqual(installedBuild(' 3.0.0-beta.2 · 9007199254740993 '),
    { version: '3.0.0-beta.2', build: '9007199254740993' })
  assert.deepEqual(installedBuild(' · 41'), { version: undefined, build: '41' })
  for (const label of [undefined, '', 'Kivio Android', '1.0.12 · -1', 'unknown · 3'])
    assert.equal(installedBuild(label), undefined)
})

test('mobile release and model links refer to separate projects and the installed snapshot', () => {
  const metadata = bundledEfforts()
  assert.equal(metadata.version, catalog.version)
  assert.ok(metadata.models > 0)
  assert.equal(metadata.models, new Set(catalog.groups.flatMap(group => group.models)).size)
  assert.equal(mobileReleases, 'https://github.com/kivio-app/kivio-mobile/releases')
  assert.equal(mobileLicense, 'https://github.com/kivio-app/kivio-mobile/blob/main/LICENSE')
  assert.equal(modelLibrary, 'https://github.com/kivio-app/kivio-models')
})

test('an offer can only be downloaded, installation always needs a separate verified result', () => {
  const offer = { status: 'offer', version: '1.0.12', ticket: '12345678-abcd-4321-baaa-123456789abc',
    size: 37211374, sha256: 'a'.repeat(64) }
  const read = (fields: object) => readPhoneUpdate(JSON.stringify({ ...offer, ...fields }))
  assert.deepEqual(updateActions(read({})), ['download'])
  assert.deepEqual(updateActions(read({ status: 'ready' })), [])
  const verified = { status: 'ready', build: '9007199254740993' }
  assert.equal(read(verified).build, verified.build)
  assert.deepEqual(updateActions(read(verified)), ['install'])
  assert.deepEqual(updateActions(read({ ...verified, status: 'permission' })), ['settings', 'install'])
  assert.deepEqual(updateActions(read({ ...verified, status: 'settings' })), ['install'])
  for (const bad of [{ ticket: '' }, { build: 123 }, { sha256: 'invalid' }, { size: 0 }, { status: 'signature' },
    { status: 'wrongApp' }, { status: 'none' }, { status: 'notNewer' }, { status: 'cancelled' }])
    assert.deepEqual(updateActions(read({ ...verified, ...bad })), [])
  assert.deepEqual(updateActions(readPhoneUpdate('not-json')), [])
})
