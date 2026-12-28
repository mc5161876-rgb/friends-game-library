import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const module = { exports: {} }
new Function('module', readFileSync(new URL('../ui/time.js', import.meta.url), 'utf8'))(module)
const { friendlyTime } = module.exports
const now = new Date(2026, 0, 14, 13, 0)
const says = (...when) => friendlyTime(new Date(...when).toISOString(), now)

test('says when things happened like a friend would', () => {
  assert.equal(says(2026, 0, 14, 12, 58), 'Just now')
  assert.equal(says(2026, 0, 14, 9), 'This morning')
  assert.equal(says(2026, 0, 13, 23), 'Last night')
  assert.equal(says(2026, 0, 13, 9), 'Yesterday')
  assert.equal(says(2026, 0, 10, 9), 'Saturday')
  assert.equal(says(2026, 0, 2, 9), 'January 2')
  assert.equal(says(2025, 11, 2, 9), 'December 2, 2025')
})
