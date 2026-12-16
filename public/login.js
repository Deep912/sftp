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
