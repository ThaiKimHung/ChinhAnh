// A clicked button keeps the keyboard focus. Shortcut keys (Space to pan, Enter to
// paste) must not press it again, but must press one that was reached with Tab.

const SELECTOR = 'button, [role="button"]';
let clicked = null;

window.addEventListener('pointerdown', (e) => {
  clicked = e.target instanceof Element ? e.target.closest(SELECTOR) : null;
}, true);

/** Whether `target` is in a button that was reached with the keyboard rather than clicked. */
export function isInKeyboardFocusedButton(target) {
  const button = target.closest(SELECTOR);
  return !!button && button !== clicked;
}
