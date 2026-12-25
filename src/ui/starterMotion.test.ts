import assert from 'node:assert/strict'
import test from 'node:test'
import { currentStarterCopy, starterPresentation } from './starterMotion'
import { StarterSession } from './starterPrompts'

test('drawer previews and dock holds never collapse the card, even when cancelled', () => {
  const rest = starterPresentation(false, false, false)
  for (const covered of [true, false, true, false]) {
    const state = starterPresentation(false, covered, false)
    assert.equal(state.target, rest.target)
    assert.equal(state.duration, rest.duration)
    assert.equal(state.paused, covered)
    assert.equal(state.pointerEvents, covered ? 'none' : 'auto')
    assert.equal(state.accessibilityElementsHidden, covered)
    assert.equal(state.importantForAccessibility, covered ? 'no-hide-descendants' : 'auto')
  }
})

test('keyboard reversals keep the same target under a drawer and reduced motion skips timing', () => {
  for (const reduce of [false, true]) {
    for (const typing of [true, false, true, false]) {
      const state = starterPresentation(typing, false, reduce)
      assert.equal(state.target, typing ? 0 : 1)
      assert.equal(state.duration === 0, reduce)
      assert.equal(state.paused, typing)
      assert.equal(state.accessibilityElementsHidden, typing)
      assert.equal(state.pointerEvents, typing ? 'none' : 'auto')
      assert.equal(starterPresentation(typing, true, reduce).target, state.target)
    }
  }
})

test('completed suggestions survive repeated cover changes only for the same live request', async () => {
  const cache = new StarterSession(() => 1, 600000)
  const key = 'scope-1'
  const input = 'topics-a'
  const prompts = ['A', 'B', 'C']
  let calls = 0
  let value: { key: string; input: string; prompts: string[] } | undefined
  for (const [typing, covered] of [[true, false], [false, true], [false, false], [true, false], [false, true], [false, false]]) {
    const state = starterPresentation(typing, covered, false)
    const old = currentStarterCopy(value, key, input)
    if (!state.paused && !old) {
      const copy = await cache.request(key, async () => { calls++; return prompts })
      if (copy) value = { key, input, prompts: copy }
    }
    if (!value) assert.equal(calls, 0)
    else assert.equal(currentStarterCopy(value, key, input), prompts)
  }
  assert.equal(calls, 1)
  assert.equal(currentStarterCopy(value, 'scope-2', input), undefined)
  assert.equal(currentStarterCopy(value, key, 'topics-b'), undefined)
  assert.equal(currentStarterCopy(value, undefined, undefined), undefined)
})
