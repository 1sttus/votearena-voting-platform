/** Live countdown into an element; re-renders every second and calls onDone once when it hits zero. */
import { html } from '../ui/dom.js';
import { countdownParts } from '../ui/format.js';

export function startCountdown(el, targetMs, { onDone } = {}) {
  let fired = false;
  const tick = () => {
    const p = countdownParts(targetMs);
    el.innerHTML = html`<div><strong>${p.d}</strong><span>days</span></div><div><strong>${String(p.h).padStart(2, '0')}</strong><span>hours</span></div><div><strong>${String(p.m).padStart(2, '0')}</strong><span>mins</span></div><div><strong>${String(p.s).padStart(2, '0')}</strong><span>secs</span></div>`;
    if (p.done && !fired) { fired = true; clearInterval(timer); onDone && onDone(); }
  };
  const timer = setInterval(tick, 1000);
  tick();
  return () => clearInterval(timer);
}
