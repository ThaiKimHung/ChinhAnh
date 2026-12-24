import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Run the hook without a DOM: React's two hooks act immediately, listeners are collected.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'react') {
      return { url: 'data:text/javascript,export const useState = v => [v, () => {}]; export const useEffect = run => run();', shortCircuit: true };
    }
    return next(specifier === './clickedButton' ? './clickedButton.js' : specifier, context);
  },
});

test('Space stays with a focused summary, and pans after one was clicked', async () => {
  const listeners = {};
  globalThis.window = { addEventListener: (type, fn) => (listeners[type] ??= []).push(fn) };
  globalThis.Element = class {
    constructor(tag) { this.tagName = tag.toUpperCase(); }
    closest(selector) { return selector.split(', ').includes(this.tagName.toLowerCase()) ? this : null; }
  };
  const { useSpaceHeld } = await import('../src/hooks/useStageInput.js');
  useSpaceHeld();
  const emit = (type, event) => listeners[type]?.forEach(fn => fn(event));
  const pans = target => {
    let prevented = false;
    emit('keydown', { code: 'Space', target, preventDefault: () => { prevented = true; } });
    emit('keyup', { code: 'Space', preventDefault() {} });
    return prevented;
  };
  const summary = new Element('summary'), body = new Element('body');
  assert.equal(pans(body), true);
  assert.equal(pans(summary), false);
  emit('pointerdown', { target: summary });
  assert.equal(pans(summary), true);
  emit('pointerdown', { target: body });
  assert.equal(pans(summary), false);
});
