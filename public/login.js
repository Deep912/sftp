const form = document.getElementById('loginForm');
const errorMsg = document.getElementById('errorMsg');
const loginBtn = document.getElementById('loginBtn');

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  errorMsg.textContent = '';
  loginBtn.classList.add('loading');
  loginBtn.disabled = true;

  const username = document.getElementById('username').value.trim();
  const password = document.getElementById('password').value;

  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json();
    if (res.ok) {
      window.location.href = '/';
      return;
    }
    errorMsg.textContent = data.error || 'Login failed.';
  } catch (err) {
    errorMsg.textContent = 'Could not reach the server. Please try again.';
  }
  loginBtn.classList.remove('loading');
  loginBtn.disabled = false;
});

// ---------- Artwork that follows the mouse ----------
// Each layer is pulled towards the mouse by a soft spring. The loop only runs while
// something is moving, and only changes transforms, which the graphics card handles.
(function followMouse() {
  const art = document.getElementById('loginArt');
  const canAnimate = window.matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)');
  const layers = [...art.querySelectorAll('.art-layer')].map((el) => ({ el, depth: Number(el.dataset.depth) }));

  const STIFFNESS = 90; // higher = follows faster
  const DAMPING = 17;   // lower = more bounce
  const MAX_TILT = 2.5;   // degrees

  // Both run from -1 to 1, measured from the middle of the window.
  const target = { x: 0, y: 0 };
  const pos = { x: 0, y: 0 };
  const speed = { x: 0, y: 0 };
  let frame = null;
  let lastTime = 0;

  function step(now) {
    const dt = Math.min((now - lastTime) / 1000, 1 / 30);
    lastTime = now;
    for (const axis of ['x', 'y']) {
      speed[axis] += ((target[axis] - pos[axis]) * STIFFNESS - speed[axis] * DAMPING) * dt;
      pos[axis] += speed[axis] * dt;
    }

    const settled = ['x', 'y'].every((axis) =>
      Math.abs(target[axis] - pos[axis]) < 0.001 && Math.abs(speed[axis]) < 0.001);
    if (settled) Object.assign(pos, target);

    art.style.transform = `rotateX(${-pos.y * MAX_TILT}deg) rotateY(${pos.x * MAX_TILT}deg)`;
    for (const { el, depth } of layers) {
      el.style.transform = `translate3d(${pos.x * depth}px, ${pos.y * depth}px, 0)`;
    }
    frame = settled ? null : requestAnimationFrame(step);
  }

  function moveTo(x, y) {
    target.x = x;
    target.y = y;
    if (frame === null) {
      lastTime = performance.now();
      frame = requestAnimationFrame(step);
    }
  }

  window.addEventListener('pointermove', (e) => {
    // offsetParent is null while the artwork is hidden on small screens.
    if (e.pointerType !== 'mouse' || !canAnimate.matches || !art.offsetParent) return;
    moveTo((e.clientX / window.innerWidth) * 2 - 1, (e.clientY / window.innerHeight) * 2 - 1);
  }, { passive: true });

  // Drift back to the middle when the mouse leaves the page.
  document.documentElement.addEventListener('pointerleave', () => moveTo(0, 0));
})();
