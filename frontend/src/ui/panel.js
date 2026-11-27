const GST = 0.18;
const fmt = (n) => '₹' + n.toFixed(2);
const seatOrdinal = (index) => ['First', 'Second', 'Third'][index] || `${index + 1}th`;
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

function buildSeatMap(seats = [], selectedIds = new Set()) {
  if (!seats.length) return '<p class="seat-map-empty">No seats available for this show.</p>';
  const rows = new Map();
  for (const seat of seats) {
    const row = seat.row_label || seat.row || '?';
    if (!rows.has(row)) rows.set(row, []);
    rows.get(row).push(seat);
  }
  return [...rows.entries()]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
    .map(([row, rowSeats]) => `<div class="seat-map-row"><span class="seat-map-row-label">${escapeHtml(row)}</span><div class="seat-map-row-seats">${rowSeats
      .sort((a, b) => (a.seat_number ?? a.number ?? 0) - (b.seat_number ?? b.number ?? 0))
      .map((seat) => {
        const number = seat.seat_number ?? seat.number ?? '';
        const selected = selectedIds.has(String(seat.id));
        const occupied = seat.status !== 'available';
        const state = occupied ? 'occupied' : selected ? 'selected' : 'available';
        const label = seat.label || `${row}${number}`;
        const aria = `Seat ${label}, ${state}${seat.price ? `, ₹${Number(seat.price).toFixed(2)}` : ''}`;
        const aisle = number === 5 || number === 9 ? ' aisle-gap' : '';
        return `<button type="button" class="seat-map-seat ${state}${aisle}" data-seat-id="${escapeHtml(seat.id)}" aria-label="${escapeHtml(aria)}" aria-pressed="${selected}" title="${escapeHtml(aria)}" ${occupied ? 'disabled' : ''}>${escapeHtml(number)}</button>`;
      }).join('')}</div></div>`).join('');
}

export function renderPanel(el, { show, shows = [], seats = [], allSeats = [], viewSeats = [], viewSeatId = null, onViewSeat, onToggleSeat, onBook, busy, error, paymentMessage, onRetry, onShowChange }) {
  if (error) {
    el.innerHTML = `<div class="error-state"><h2>Theater unavailable</h2><p>${escapeHtml(error)}</p><button id="retry">Retry connection</button></div>`;
    el.querySelector('#retry').onclick = onRetry;
    return;
  }
  if (!show) {
    el.innerHTML = '<div class="loading-state">Connecting to theater…</div>';
    return;
  }
  const base = seats.reduce((a, s) => a + s.price, 0);
  const total = base * (1 + GST);
  const selectedIds = new Set(seats.map((seat) => String(seat.id)));
  el.innerHTML = `
    ${shows.length > 1 ? `<label class="show-picker">Show<select id="show-select">${shows.map((item) => `<option value="${item.id}" ${item.id === show.id ? 'selected' : ''}>${escapeHtml(item.movie)} · ${escapeHtml(item.cinema)} · ${escapeHtml(new Date(item.starts_at).toLocaleString())}</option>`).join('')}</select></label>` : ''}
    <h2>${show.movie}</h2>
    <div class="sub">${show.cinema}<br>${new Date(show.starts_at).toLocaleString()}</div>
    <section class="seat-map" aria-label="Choose seats">
      <h3>Choose your seats</h3>
      <div class="seat-map-screen">SCREEN</div>
      <div class="seat-map-legend"><span><i class="seat-key available"></i>Available</span><span><i class="seat-key selected"></i>Selected</span><span><i class="seat-key occupied"></i>Occupied</span></div>
      <div class="seat-map-rows">${buildSeatMap(allSeats, selectedIds)}</div>
      <p class="seat-map-hint">Tap a numbered seat here or select it in the 3D hall.</p>
    </section>
    ${viewSeats.length ? `<label class="seat-view-picker">${seats.length ? 'Preview screen from your seat' : 'View booked seat from'}<select id="seat-view-select" aria-label="Choose which seat to preview">${viewSeats.map((seat, index) => {
      const label = seat.label || `${seat.row_label || seat.row || ''}${seat.seat_number ?? seat.number ?? ''}`;
      return `<option value="${escapeHtml(seat.id)}" ${String(seat.id) === String(viewSeatId) ? 'selected' : ''}>${seatOrdinal(index)} seat · ${escapeHtml(label)}</option>`;
    }).join('')}</select></label>` : ''}
    ${seats.map((s) => `<div class="row"><span>${s.label || `${s.row}${s.number}`} · ${s.section}</span><span>${fmt(s.price)}</span></div>`).join('')}
    <div class="total"><span>Total (+18% GST)</span><span>${fmt(total)}</span></div>
    ${paymentMessage ? `<p class="payment-message" role="status">${escapeHtml(paymentMessage)}</p>` : ''}
    <button id="book" ${seats.length === 0 || busy ? 'disabled' : ''}>${busy ? 'Opening secure checkout…' : `Pay ${fmt(total)}`}</button>
  `;
  const showSelect = el.querySelector('#show-select');
  if (showSelect) showSelect.onchange = () => onShowChange?.(Number(showSelect.value));
  const seatViewSelect = el.querySelector('#seat-view-select');
  if (seatViewSelect) seatViewSelect.onchange = () => onViewSeat?.(seatViewSelect.value);
  const seatById = new Map(allSeats.map((seat) => [String(seat.id), seat]));
  el.querySelectorAll('.seat-map-seat:not(:disabled)').forEach((button) => {
    button.onclick = () => {
      const seat = seatById.get(button.dataset.seatId);
      if (seat) onToggleSeat?.(seat.id);
    };
  });
  el.querySelector('#book').onclick = onBook;
}
