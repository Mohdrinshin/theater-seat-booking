import * as THREE from 'three';
import './style.css';
import { getHealth, getSeats, getShows, getShowHall, createCheckout, verifyPayment, getPaymentStatus, cancelCheckout } from './api.js';
import { createTheater } from './theater/scene.js';
import { SeatManager } from './theater/seats.js';
import { renderPanel } from './ui/panel.js';

let theater = null;
let seats = null;
const panel = document.getElementById('panel');
const btnOrbit = document.getElementById('btn-orbit');
const btnSeat = document.getElementById('btn-seat');
const btnAudio = document.getElementById('btn-audio');
const btnQuality = document.getElementById('btn-quality');
const btnBuilder = document.getElementById('btn-builder');
const btnBestSeat = document.getElementById('btn-best-seat');
const btnYourSeat = document.getElementById('btn-your-seat');
const bestSeatStatus = document.getElementById('best-seat-status');
const builderRoot = document.getElementById('builder');
const ambience = new Audio('/assets/audio/ambience.mp3');
ambience.loop = true;
ambience.volume = 0.25;
let ambienceOn = false;
let builder = null;

let show = null;
let previewSeat = null;
let lastBookedSeatIds = [];
let lastBookedShowId = null;
let activeSeatViewId = null;
let shows = [];
let selectedShowId = null;
let busy = false;
let loadError = '';
let paymentMessage = '';
const QUALITY_MODES = ['auto', 'high', 'medium', 'low'];
let qualityMode = (() => {
  try {
    const stored = localStorage.getItem('theater-render-quality');
    return QUALITY_MODES.includes(stored) ? stored : 'auto';
  } catch { return 'auto'; }
})();

function updateQualityButton(state = theater?.getQualityState?.()) {
  const label = qualityMode === 'auto' ? 'Auto' : qualityMode[0].toUpperCase() + qualityMode.slice(1);
  btnQuality.textContent = `Quality: ${label}`;
  const fps = Number.isFinite(state?.fps) ? ` About ${Math.round(state.fps)} FPS.` : '';
  const detail = state?.quality ? ` Current level: ${state.quality}.${fps}` : '';
  btnQuality.setAttribute('aria-label', `Rendering quality: ${label}.${detail}`);
  const calls = Number.isFinite(state?.drawCalls) ? ` Current draw calls: ${state.drawCalls}.` : '';
  btnQuality.title = `Click to change quality. Auto selects quality based on device performance.${detail}${calls}`;
}

async function load() {
  loadError = '';
  previewSeat = null;
  refreshUI();
  try {
    await getHealth();
    shows = await getShows();
    if (!shows.length) throw new Error('No shows are available yet.');
    let showSeats;
    if (selectedShowId !== null && shows.some((item) => item.id === selectedShowId)) {
      show = shows.find((item) => item.id === selectedShowId);
      showSeats = await getSeats(show.id);
    } else {
      const candidates = await Promise.all(shows.map(async (item) => ({ item, seats: await getSeats(item.id) })));
      const preferred = candidates.reduce((best, candidate) => candidate.seats.length > best.seats.length ? candidate : best);
      show = preferred.item;
      selectedShowId = show.id;
      showSeats = preferred.seats;
    }
    const hall = await getShowHall(show.id);
    if (seats) seats.dispose();
    if (theater) theater.dispose();
    theater = createTheater(document.getElementById('canvas-wrap'), {
      room: hall ? { width: hall.room_width, depth: hall.room_depth, height: hall.room_height } : undefined,
      screen: hall?.screen, theme: hall?.room_theme, themeOptions: hall?.theme_options, seats: showSeats,
      qualityMode, onQualityChange: updateQualityButton,
    });
    updateQualityButton();
    seats = new SeatManager(theater.scene);
    seats.build(showSeats);
    bindSeatPicking();
  } catch (e) {
    show = null;
    if (seats) seats.build([]);
    loadError = e instanceof TypeError && e.message === 'Failed to fetch'
      ? 'The API at http://localhost:8000 is unavailable. Start PostgreSQL and the backend, then retry.'
      : `Unable to load theater data: ${e?.message || 'Unknown error.'}`;
    console.error('Unable to load theater data:', e);
  }
  refreshUI();
}

function refreshUI() {
  const selectedSeats = seats?.selectedSeats() || [];
  const seatsById = new Map((seats?.allSeats() || []).map((seat) => [String(seat.id), seat]));
  // Keep booking order so the selector's First/Second/Third labels match checkout.
  const bookedSeats = show?.id === lastBookedShowId
    ? lastBookedSeatIds.map((id) => seatsById.get(String(id))).filter(Boolean)
    : [];
  const seatsForView = selectedSeats.length ? selectedSeats : bookedSeats;
  if (!seatsForView.some((seat) => String(seat.id) === String(activeSeatViewId))) {
    activeSeatViewId = seatsForView.length ? String(seatsForView[0].id) : null;
  }
  renderPanel(panel, { show, seats: seats?.selectedSeats() || [], allSeats: seats?.allSeats() || [],
    onToggleSeat: (id) => {
      seats?.toggle(id);
      const nextSelected = seats?.selectedSeats() || [];
      const nextViewSeat = nextSelected.find((seat) => String(seat.id) === String(id))
        || nextSelected.find((seat) => String(seat.id) === String(activeSeatViewId))
        || nextSelected[0];
      if (nextViewSeat) {
        activeSeatViewId = String(nextViewSeat.id);
        previewSeat = null;
        theater?.seatView(nextViewSeat);
        btnSeat.classList.add('active'); btnOrbit.classList.remove('active');
      }
      theater?.invalidate(); refreshUI();
    },
    viewSeats: seatsForView, viewSeatId: activeSeatViewId,
    onViewSeat: (id) => {
      const seat = seatsForView.find((item) => String(item.id) === String(id));
      if (!seat) return;
      activeSeatViewId = String(seat.id);
      previewSeat = null;
      theater?.seatView(seat);
      btnSeat.classList.add('active'); btnOrbit.classList.remove('active');
      refreshUI();
    },
    busy, error: loadError,
    shows, paymentMessage, onBook: book, onRetry: load,
    onShowChange: (id) => { selectedShowId = id; activeSeatViewId = null; load(); } });
  btnSeat.disabled = !seats || (selectedSeats.length === 0 && !previewSeat && bookedSeats.length === 0);
  btnYourSeat.disabled = seatsForView.length === 0;
  btnYourSeat.textContent = bookedSeats.length && !selectedSeats.length
    ? (bookedSeats.length > 1 ? '◉ Booked seats view' : '◉ Booked seat view')
    : (selectedSeats.length > 1 ? '◉ Your seats view' : '◉ Your seat view');
  const available = seats?.availableSeats() || [];
  btnBestSeat.disabled = available.length === 0;
  if (!available.length) bestSeatStatus.textContent = show ? 'No available seats for this show.' : 'Theater seats will appear here when loaded.';
  else if (previewSeat) bestSeatStatus.textContent = `Previewing ${seatLabel(previewSeat)} · not selected`;
  else bestSeatStatus.textContent = `${available.length} available · preview only, select a seat to book.`;
}

function seatLabel(seat) {
  return seat.label || `${seat.row_label || seat.row || ''}${seat.seat_number ?? seat.number ?? ''}` || 'seat';
}

function bestAvailableSeat() {
  const available = seats?.availableSeats() || [];
  if (!available.length) return null;
  const all = seats.allSeats();
  const zValues = all.map((seat) => Number.isFinite(seat.z) ? seat.z : null).filter((z) => z !== null);
  const minZ = zValues.length ? Math.min(...zValues) : 0;
  const maxZ = zValues.length ? Math.max(...zValues) : 1;
  // A centered seat around 62% of the seating depth gives a balanced view
  // while avoiding an assumption that the geometrically middle row is best.
  const idealZ = minZ + (maxZ - minZ) * .62;
  const depthRange = Math.max(1, maxZ - minZ);
  return available.reduce((best, seat) => {
    const x = Number.isFinite(seat.x) ? seat.x : 0;
    const z = Number.isFinite(seat.z) ? seat.z : idealZ;
    const score = Math.abs(x) / 12 * .8 + Math.abs(z - idealZ) / depthRange;
    return !best || score < best.score ? { seat, score } : best;
  }, null)?.seat || null;
}

function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-razorpay-checkout]');
    if (existing) {
      existing.addEventListener('load', resolve, { once: true });
      existing.addEventListener('error', reject, { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.dataset.razorpayCheckout = 'true';
    script.onload = resolve;
    script.onerror = () => reject(new Error('Could not load Razorpay Checkout. Check your connection and retry.'));
    document.head.append(script);
  });
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function confirmPayment(order, response, seatIds = []) {
  try {
    let result = await verifyPayment({
      attempt_id: order.attempt_id,
      razorpay_order_id: response.razorpay_order_id,
      razorpay_payment_id: response.razorpay_payment_id,
      razorpay_signature: response.razorpay_signature,
    });
    for (let retry = 0; result.status === 'pending' && retry < 8; retry += 1) {
      await delay(1000);
      result = await getPaymentStatus(order.attempt_id);
    }
    if (result.status === 'paid') {
      lastBookedSeatIds = seatIds.map(String);
      lastBookedShowId = show?.id ?? null;
      activeSeatViewId = lastBookedSeatIds[0] || null;
      paymentMessage = 'Payment captured. Your seats are confirmed.';
      await load();
      const bookedSeats = seats?.allSeats().filter((seat) => lastBookedSeatIds.includes(String(seat.id))) || [];
      if (bookedSeats.length) {
        const firstBookedSeat = bookedSeats.find((seat) => String(seat.id) === String(activeSeatViewId)) || bookedSeats[0];
        theater?.seatView(firstBookedSeat);
        btnSeat.classList.add('active'); btnOrbit.classList.remove('active');
      }
      alert('Payment successful — your seats are booked.');
    } else if (result.status === 'refunded') {
      paymentMessage = 'The seats could not be confirmed. Razorpay refund has been initiated.';
      await load();
      alert('Payment was captured after the seat hold expired. A refund has been initiated.');
    } else if (result.status === 'refund_required') {
      paymentMessage = 'Payment captured. The cinema is processing a refund because the seat hold expired.';
      await load();
      alert('Payment was captured after the seat hold expired. Please contact the cinema for your refund.');
    } else {
      paymentMessage = 'Payment confirmation is still processing. Your seats remain held briefly.';
      await load();
      alert('Payment is still processing. Your booking will update when Razorpay confirms it.');
    }
  } catch (error) {
    paymentMessage = 'Payment confirmation is still processing. Check again in a moment.';
    await load();
    alert(error.message || 'Payment confirmation is still processing. Please check again shortly.');
  } finally {
    busy = false;
    refreshUI();
  }
}

async function book() {
  if (!show) return;
  busy = true; paymentMessage = ''; refreshUI();
  let order = null;
  let checkoutReturned = false;
  try {
    await loadRazorpay();
    const selected = seats.selectedSeats();
    const ids = selected.map((seat) => seat.id);
    order = await createCheckout(show.id, ids);
    const checkout = new window.Razorpay({
      key: order.key_id,
      amount: order.amount,
      currency: order.currency,
      name: 'PVR Cinema',
      description: `${order.movie} · ${order.seats.join(', ')}`,
      order_id: order.order_id,
      theme: { color: '#c6a14a' },
      handler: (response) => {
        checkoutReturned = true;
        confirmPayment(order, response, ids);
      },
      modal: {
        ondismiss: async () => {
          if (!checkoutReturned && order) {
            try { await cancelCheckout(order.attempt_id); } catch { /* the server hold still expires automatically */ }
            busy = false;
            refreshUI();
          }
        },
      },
    });
    checkout.on('payment.failed', (event) => {
      paymentMessage = event.error?.description || 'Payment failed. You can retry in the Razorpay window.';
      refreshUI();
    });
    checkout.open();
  } catch (e) {
    if (order) {
      try { await cancelCheckout(order.attempt_id); } catch { /* the server hold still expires automatically */ }
    }
    paymentMessage = e.message || 'Could not start payment.';
    alert(paymentMessage);
    busy = false; refreshUI();
  }
}

// --- click-to-select (ignore drags used for orbiting) ---------------------
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let down = null;
function bindSeatPicking() {
  const canvas = theater.renderer.domElement;
  canvas.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
  canvas.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, theater.camera);
    const id = seats.pick(ray);
    if (id !== undefined) {
      previewSeat = null;
      seats.toggle(id);
      const nextSelected = seats.selectedSeats();
      const nextViewSeat = nextSelected.find((seat) => String(seat.id) === String(id))
        || nextSelected.find((seat) => String(seat.id) === String(activeSeatViewId))
        || nextSelected[0];
      if (nextViewSeat) {
        activeSeatViewId = String(nextViewSeat.id);
        theater.seatView(nextViewSeat);
        btnSeat.classList.add('active'); btnOrbit.classList.remove('active');
      }
      theater.invalidate(); refreshUI();
    }
  });
}

// --- camera buttons --------------------------------------------------------
btnOrbit.onclick = () => { previewSeat = null; theater?.orbitView(); btnOrbit.classList.add('active'); btnSeat.classList.remove('active'); refreshUI(); };
btnSeat.onclick = () => {
  if (previewSeat) theater?.seatView(previewSeat);
  else {
    const selectedSeats = seats?.selectedSeats() || [];
    const seatsById = new Map((seats?.allSeats() || []).map((seat) => [String(seat.id), seat]));
    const bookedSeats = show?.id === lastBookedShowId
      ? lastBookedSeatIds.map((id) => seatsById.get(String(id))).filter(Boolean)
      : [];
    const seatsToView = selectedSeats.length ? selectedSeats : bookedSeats;
    const seat = seatsToView.find((item) => String(item.id) === String(activeSeatViewId)) || seatsToView[0];
    if (!seat) return;
    activeSeatViewId = String(seat.id);
    theater?.seatView(seat);
  }
  btnSeat.classList.add('active'); btnOrbit.classList.remove('active');
};
document.querySelectorAll('#theater-nav [data-move]').forEach((button) => {
  button.addEventListener('click', () => {
    theater?.moveCamera(button.dataset.move);
    btnOrbit.classList.remove('active');
    btnSeat.classList.remove('active');
  });
});
document.querySelectorAll('#theater-nav [data-view]').forEach((button) => {
  button.addEventListener('click', () => {
    previewSeat = null;
    activeSeatViewId = null;
    theater?.viewPreset(button.dataset.view);
    btnOrbit.classList.remove('active');
    btnSeat.classList.remove('active');
    refreshUI();
  });
});
btnBestSeat.onclick = () => {
  const candidate = bestAvailableSeat();
  if (!candidate) return;
  previewSeat = candidate;
  activeSeatViewId = null;
  theater?.seatView(candidate);
  btnSeat.classList.add('active');
  btnOrbit.classList.remove('active');
  refreshUI();
};
btnYourSeat.onclick = () => {
  const selectedSeats = seats?.selectedSeats() || [];
  const seatsById = new Map((seats?.allSeats() || []).map((seat) => [String(seat.id), seat]));
  const bookedSeats = !selectedSeats.length && show?.id === lastBookedShowId
    ? lastBookedSeatIds.map((id) => seatsById.get(String(id))).filter(Boolean)
    : [];
  const seatsToView = selectedSeats.length ? selectedSeats : bookedSeats;
  if (!seatsToView.length) return;
  previewSeat = null;
  const seat = seatsToView.find((item) => String(item.id) === String(activeSeatViewId)) || seatsToView[0];
  activeSeatViewId = String(seat.id);
  theater?.seatView(seat);
  btnSeat.classList.add('active');
  btnOrbit.classList.remove('active');
  refreshUI();
};
btnOrbit.classList.add('active');

btnQuality.onclick = () => {
  const index = QUALITY_MODES.indexOf(qualityMode);
  qualityMode = QUALITY_MODES[(index + 1) % QUALITY_MODES.length];
  try { localStorage.setItem('theater-render-quality', qualityMode); } catch { /* preference persistence is optional */ }
  theater?.setQualityMode(qualityMode);
  updateQualityButton();
};
updateQualityButton();

btnAudio.onclick = async () => {
  if (ambienceOn) {
    ambience.pause();
    ambienceOn = false;
  } else {
    try {
      await ambience.play();
      ambienceOn = true;
    } catch (error) {
      console.warn('Could not start auditorium ambience:', error);
    }
  }
  btnAudio.textContent = `Sound: ${ambienceOn ? 'On' : 'Off'}`;
  btnAudio.setAttribute('aria-pressed', String(ambienceOn));
  btnAudio.setAttribute('aria-label', `Turn ambience ${ambienceOn ? 'off' : 'on'}`);
  btnAudio.classList.toggle('active', ambienceOn);
};

window.addEventListener('pagehide', () => ambience.pause(), { once: true });

btnBuilder.onclick = async () => {
  const { createBuilder } = await import('./ui/builder.js');
  document.getElementById('app').hidden = true;
  builderRoot.hidden = false;
  builder = createBuilder(builderRoot, () => {
    builder?.destroy();
    builder = null;
    builderRoot.hidden = true;
    document.getElementById('app').hidden = false;
  });
};

const initialLoad = load();
if (new URLSearchParams(window.location.search).get('studio') === '1') {
  initialLoad.finally(() => btnBuilder.click());
}
