const localApiBase = import.meta.env.VITE_API_BASE_URL || (
  window.location.hostname === 'localhost' && window.location.port === '5173'
    ? 'http://localhost:8000'
    : ''
);
const apiUrl = (path) => `${localApiBase}${path}`;

const json = async (res) => {
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error(contentType.includes('text/html')
      ? 'The API returned the theater page instead of JSON. Check that /api is proxied to the backend at http://localhost:8000.'
      : `The API returned an unexpected response (${contentType || 'unknown content type'}).`);
  }
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || res.statusText);
  return res.json();
};

export const getShows = () => fetch(apiUrl('/api/shows')).then(json);
export const getHealth = () => fetch(apiUrl('/api/health')).then(json);
export const getSeats = (showId) => fetch(apiUrl(`/api/shows/${showId}/seats`)).then(json);
export const getShowHall = (showId) => fetch(apiUrl(`/api/shows/${showId}/hall`)).then(json);
export const holdSeats = (showId, seatIds) =>
  fetch(apiUrl(`/api/shows/${showId}/hold`), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ seat_ids: seatIds }),
  }).then(json);
export const bookSeats = (showId, seatIds, holdToken) =>
  fetch(apiUrl(`/api/shows/${showId}/book`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ seat_ids: seatIds, ...(holdToken ? { hold_token: holdToken } : {}) }),
  }).then(json);
export const createCheckout = (showId, seatIds) =>
  fetch(apiUrl(`/api/shows/${showId}/checkout`), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ seat_ids: seatIds }),
  }).then(json);
export const verifyPayment = (payment) =>
  fetch(apiUrl('/api/payments/verify'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payment),
  }).then(json);
export const getPaymentStatus = (attemptId) => fetch(apiUrl(`/api/payments/${attemptId}`)).then(json);
export const cancelCheckout = (attemptId) =>
  fetch(apiUrl(`/api/payments/${attemptId}/cancel`), { method: 'POST' }).then(json);

const ownerJson = (path, token, options = {}) => fetch(apiUrl(path), {
  ...options,
  headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}`, ...options.headers },
}).then(json);

export const ownerRegister = (email, password) => fetch(apiUrl('/api/auth/register'), {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, role: 'owner' }),
}).then(json);
export const ownerLogin = (email, password) => fetch(apiUrl('/api/auth/login'), {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
}).then(json);
export const customerRegister = (email, password) => fetch(apiUrl('/api/auth/register'), {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, role: 'customer' }),
}).then(json);
export const customerLogin = (email, password) => fetch(apiUrl('/api/auth/login'), {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
}).then(json);
export const getDesigns = () => fetch(apiUrl('/api/seat-designs')).then(json);
export const getRoomThemes = () => fetch(apiUrl('/api/room-themes')).then(json);
export const getHalls = (token) => ownerJson('/api/halls', token);
export const createHall = (token, hall) => ownerJson('/api/halls', token, { method: 'POST', body: JSON.stringify(hall) });
export const saveHall = (token, id, hall) => ownerJson(`/api/halls/${id}`, token, { method: 'PUT', body: JSON.stringify(hall) });
export const saveLayout = (token, id, layout) => ownerJson(`/api/halls/${id}/layout`, token, { method: 'PUT', body: JSON.stringify(layout) });
export const publishHall = (token, id) => ownerJson(`/api/halls/${id}/publish`, token, { method: 'POST' });
