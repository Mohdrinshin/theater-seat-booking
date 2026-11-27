import './site.css';

const actions = document.getElementById('site-account-actions');
let email = '';
try {
  if (localStorage.getItem('theater-user-token')) email = localStorage.getItem('theater-user-email') || '';
} catch { /* private browsing can disable local storage */ }

if (actions && email) {
  const welcome = document.createElement('span');
  welcome.className = 'sign-in-link';
  welcome.textContent = `Hi, ${email.split('@')[0]}`;
  const booking = document.createElement('a');
  booking.className = 'button button-small';
  booking.href = '/booking.html';
  booking.textContent = 'Book seats';
  const signOut = document.createElement('button');
  signOut.className = 'sign-in-link sign-out-link';
  signOut.type = 'button';
  signOut.textContent = 'Sign out';
  signOut.addEventListener('click', () => {
    try {
      localStorage.removeItem('theater-user-token');
      localStorage.removeItem('theater-user-email');
    } catch { /* sign-out still returns to the guest home */ }
    window.location.reload();
  });
  actions.replaceChildren(welcome, booking, signOut);
}
