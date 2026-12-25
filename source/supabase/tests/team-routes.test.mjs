// The last-super-admin guard in the team routes (docs/04), with the stand-ins of
// routes.test.mjs. Run with `npm test`.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { calls, fakes, resetStubs } from './stubs/stubs.mjs'

const SITE = 'https://cms.example.com'
const ONE = '00000000-0000-4000-8000-0000000000b1'
const TWO = '00000000-0000-4000-8000-0000000000b2'
const row = (user_id) => ({ user_id, role: 'super_admin', deactivated_at: null })
const member = (id) => fakes.tables.user_roles.find((r) => r.user_id === id)

async function send(action, id, body) {
  const route = await import(new URL(`../../app/api/admin/users/[id]/${action}/route.ts`, import.meta.url).href)
  const method = action === 'role' ? 'PATCH' : 'POST'
  const request = new Request(`${SITE}/api/admin/users/${id}/${action}`, {
    method,
    headers: { 'content-type': 'application/json', origin: SITE, host: 'cms.example.com' },
    body: JSON.stringify(body ?? {}),
  })
  return route[method](request, { params: Promise.resolve({ id }) })
}
const demote = (id) => send('role', id, { role: 'admin' })
const deactivate = (id) => send('deactivate', id)

beforeEach(resetStubs)

test('the only active super-admin cannot be demoted or deactivated', async () => {
  fakes.tables.user_roles = [row(ONE), { ...row(TWO), deactivated_at: '2026-01-01T00:00:00Z' }]
  assert.equal((await demote(ONE)).status, 400)
  assert.equal((await deactivate(ONE)).status, 400)
  assert.deepEqual(member(ONE), row(ONE))
  assert.deepEqual(calls.authUpdates, [])
})

test('with another active super-admin, both go through', async () => {
  fakes.tables.user_roles = [row(ONE), row(TWO)]
  assert.equal((await demote(ONE)).status, 200)
  assert.equal(member(ONE).role, 'admin')
  fakes.tables.user_roles = [row(ONE), row(TWO)]
  assert.equal((await deactivate(ONE)).status, 200)
  assert.ok(member(ONE).deactivated_at)
  assert.deepEqual(calls.audit, ['user.role_change', 'user.deactivate'])
})

test('when the check cannot be made, nothing is changed and the reason is given', async () => {
  for (const change of [demote, deactivate]) {
    fakes.tables.user_roles = [row(ONE)]
    fakes.failSelectOnce.user_roles = 'timeout'
    const res = await change(ONE)
    assert.equal(res.status, 500)
    assert.match((await res.json()).error, /nothing was changed/)
    assert.deepEqual(member(ONE), row(ONE))
  }
  assert.deepEqual(calls.authUpdates, [])
  assert.deepEqual(calls.audit, [])
})

test('an active super-admin always remains', async () => {
  for (const change of [demote, deactivate]) {
    fakes.tables.user_roles = [row(ONE), row(TWO)]
    fakes.beforeUpdate.user_roles = () => { member(TWO).role = 'admin' }
    const res = await change(ONE)
    assert.equal(res.status, 500)
    assert.match((await res.json()).error, /was put back/)
    assert.deepEqual(member(ONE), row(ONE))
    // The same when the account became a super-admin a moment ago.
    fakes.tables.user_roles = [{ ...row(ONE), role: 'admin' }, row(TWO)]
    fakes.beforeUpdate.user_roles = () => { member(ONE).role = 'super_admin'; member(TWO).role = 'admin' }
    assert.ok((await change(ONE)).status >= 400)
    assert.deepEqual(member(ONE), row(ONE))
  }
  assert.deepEqual(calls.authUpdates.map((u) => u.changes.ban_duration), ['876000h', 'none', '876000h', 'none'])
  assert.deepEqual(calls.audit, [])
})

test('an account that was already changed is never put back', async () => {
  fakes.tables.user_roles = [row(ONE), row(TWO)]
  fakes.beforeUpdate.user_roles = () => { member(ONE).role = 'admin'; fakes.failSelectOnce.user_roles = 'timeout' }
  assert.equal((await demote(ONE)).status, 409)
  assert.equal(member(ONE).role, 'admin')
  delete fakes.failSelectOnce.user_roles
  const off = '2026-01-01T00:00:00Z'
  fakes.tables.user_roles = [row(ONE), row(TWO)]
  fakes.beforeUpdate.user_roles = () => { member(ONE).deactivated_at = off; fakes.failSelectOnce.user_roles = 'timeout' }
  assert.equal((await deactivate(ONE)).status, 200)
  assert.equal(member(ONE).deactivated_at, off)
})

test('a put-back that fails says so and is on record', async () => {
  fakes.tables.user_roles = [row(ONE), row(TWO)]
  fakes.beforeUpdate.user_roles = () => { member(TWO).role = 'admin'; fakes.failUnban = 'auth is down' }
  const res = await deactivate(ONE)
  assert.equal(res.status, 500)
  assert.match((await res.json()).error, /could not be put back: auth is down/)
  assert.ok(member(ONE).deactivated_at, 'never active while the account cannot sign in')
  assert.deepEqual(calls.audit, ['user.deactivate'])
})

test('when the second look cannot be made, the account is put back too', async () => {
  for (const change of [demote, deactivate]) {
    fakes.tables.user_roles = [row(ONE), row(TWO)]
    fakes.beforeUpdate.user_roles = () => { fakes.failSelectOnce.user_roles = 'timeout' }
    assert.equal((await change(ONE)).status, 500)
    assert.deepEqual(member(ONE), row(ONE))
  }
  assert.deepEqual(calls.audit, [])
})
