import './account.css';
import { customerLogin, customerRegister } from './api.js';

const mode = document.body.dataset.authMode === 'signup' ? 'signup' : 'login';
const form = document.getElementById('account-form');
const status = document.getElementById('account-message');
const submit = document.getElementById('account-submit');

form?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;
  const values = new FormData(form);
  const email = String(values.get('email') || '').trim().toLowerCase();
  const password = String(values.get('password') || '');
  if (mode === 'signup' && password !== values.get('confirmPassword')) {
    status.textContent = 'Those passwords do not match. Please check and try again.';
    status.classList.remove('success');
    form.elements.confirmPassword.focus();
    return;
  }

  status.textContent = '';
  status.classList.remove('success');
  submit.disabled = true;
  submit.textContent = mode === 'signup' ? 'Creating your account…' : 'Signing in…';
  try {
    const result = mode === 'signup'
      ? await customerRegister(email, password)
      : await customerLogin(email, password);
    try {
      localStorage.setItem('theater-user-token', result.access_token);
      localStorage.setItem('theater-user-email', email);
    } catch { /* account creation/sign-in still succeeds if storage is unavailable */ }
    status.textContent = mode === 'signup' ? 'Your account is ready. Opening the theater…' : 'Welcome back. Opening the theater…';
    status.classList.add('success');
    window.setTimeout(() => window.location.assign('/booking.html'), 450);
  } catch (error) {
    status.textContent = error instanceof TypeError && error.message === 'Failed to fetch'
      ? 'We could not reach the server. Check your connection and try again.'
      : error.message || 'Something went wrong. Please try again.';
    submit.disabled = false;
    submit.innerHTML = mode === 'signup' ? 'Create account <span aria-hidden="true">→</span>' : 'Sign in <span aria-hidden="true">→</span>';
  }
});
