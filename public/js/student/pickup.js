import { apiRequest } from './api.js';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

let initialized = false;

export function renderPickup(requests = []) {
  const state = document.getElementById('pickup-state');
  const list = document.getElementById('pickup-list');
  const ready = requests.filter((request) => request.workflow_stage === 'READY_FOR_PICKUP');
  list.replaceChildren();
  if (!ready.length) {
    state.className = 'empty-state';
    state.textContent = 'No requests are ready for pickup yet.';
    return;
  }
  state.className = 'card-description';
    state.textContent = 'Choose a ready request to load its claim QR pass.';
  for (const request of ready) {
    const card = element('article', 'request-card');
    const title = element('h3', 'request-name', request.document_name);
    const code = element('p', 'tracking-code', request.tracking_code);
    const detail = element('p', 'card-description', request.release_window
      ? 'Release window: ' + request.release_window
      : 'Ask CMDI for your assigned release window.');
    const button = element('button', 'button button-primary button-small', 'Show Claim QR');
    button.type = 'button';
    button.dataset.pickupRequestId = String(request.id);
    const pass = element('div', 'hidden');
    pass.dataset.pickupPass = '';
    card.append(title, code, detail, button, pass);
    list.append(card);
  }

  if (initialized) {
    window.requestAnimationFrame(() => list.querySelectorAll('[data-pickup-request-id]').forEach((button) => button.click()));
    return;
  }
  initialized = true;
  list.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-pickup-request-id]');
    if (!button || button.disabled) return;
    const card = button.closest('.request-card');
    const container = card.querySelector('[data-pickup-pass]');
    button.disabled = true;
    button.textContent = 'Loading pass…';
    try {
      const pass = await apiRequest('/student/requests/' + encodeURIComponent(button.dataset.pickupRequestId) + '/pickup-pass');
      const qr = element('div', 'pickup-qr');
      if (window.QRCode) new QRCode(qr, { text: pass.qrPayload, width: 320, height: 320, correctLevel: QRCode.CorrectLevel.M });
      else qr.textContent = 'QR code library unavailable. Use claim number ' + pass.claimCode;
      const download = element('a', 'button button-secondary button-small', 'Download QR');
      download.href = qr.querySelector('canvas')?.toDataURL('image/png') || qr.querySelector('img')?.src || '#';
      download.download = pass.claimCode + '.png';
      download.addEventListener('click', () => {
        const canvas = qr.querySelector('canvas');
        if (canvas) download.href = canvas.toDataURL('image/png');
        else { const image = qr.querySelector('img'); if (image) download.href = image.src; }
      });
      const facts = element('div');
      facts.append(
        element('h4', 'card-title', pass.documentName),
        element('p', 'card-description', pass.studentName),
        element('p', 'claim-number', 'Claim Number: ' + pass.claimCode),
        element('p', 'tracking-code', pass.trackingCode),
        element('p', 'card-description', pass.releaseWindow ? 'Release window: ' + pass.releaseWindow : 'Release window not assigned'),
      );
      facts.append(download);
      container.replaceChildren(qr, facts);
      container.classList.remove('hidden');
      button.textContent = 'Refresh pickup QR pass';
    } catch (error) {
      container.className = 'error-state';
      container.textContent = error.message || 'The pickup pass could not be loaded.';
      container.classList.remove('hidden');
      button.textContent = 'Try again';
    } finally {
      button.disabled = false;
    }
  });
  list.querySelectorAll('[data-pickup-request-id]').forEach((button) => button.click());
}

export function setPickupLoading() {
  const state = document.getElementById('pickup-state');
  state.className = 'loading-state';
  state.textContent = 'Checking ready requests…';
}

export function showPickupError(error) {
  const state = document.getElementById('pickup-state');
  state.className = 'error-state';
  state.textContent = error?.message || 'Pickup passes could not be loaded.';
}
