import { apiRequest } from './api.js';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function money(value) {
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(Number(value || 0));
}

function statusFor(request) {
  if (request.workflow_stage === 'RELEASED') return 'RELEASED';
  if (request.workflow_stage === 'READY_FOR_PICKUP') return 'READY FOR CLAIM';
  return request.queued_for_next_day ? 'QUEUED FOR NEXT WORKING DAY' : 'FOR PROCESSING';
}

function renderCard(request) {
  const card = element('article', 'request-card pickup-request-card');
  const heading = element('div', 'request-topline');
  const name = element('div');
  name.append(element('h3', 'request-name', request.document_name), element('span', 'tracking-code', request.tracking_code));
  const status = statusFor(request);
  const badge = element('span', 'status-badge ' + (status === 'READY FOR CLAIM' || status === 'RELEASED' ? 'status-ready' : request.queued_for_next_day ? 'status-queued' : 'status-pending'), status);
  heading.append(name, badge);
  const meta = element('div', 'request-meta');
  meta.append(
    element('span', '', 'Quantity: ' + (request.quantity || 1)),
    element('span', '', 'Total: ' + money(request.computed_total_fee)),
    element('span', '', 'Claiming: ' + (request.claiming_mode === 'REPRESENTATIVE' ? 'Authorized Representative' : 'Claiming Personally')),
    element('span', '', 'Estimated turnaround: ' + (request.processing_days_label || 'Contact the Registrar for an estimate.')),
  );
  card.append(heading, meta);
  const sync = element('button', 'button button-secondary button-small pickup-sync', 'Refresh / Sync Status');
  sync.type = 'button';
  sync.dataset.pickupSync = '';
  card.append(sync);
  if (request.workflow_stage === 'READY_FOR_PICKUP') {
    const button = element('button', 'button button-primary button-small', 'Load Claim Number & QR Code');
    button.type = 'button';
    button.dataset.pickupRequestId = String(request.id);
    const pass = element('div', 'pickup-pass-content hidden');
    pass.dataset.pickupPass = '';
    card.append(button, pass);
  } else if (request.workflow_stage === 'RELEASED') {
    card.append(element('p', 'pickup-status-banner', 'This document has been released.'));
  } else {
    card.append(element('p', 'pickup-status-banner', 'Your document is currently being processed by the Registrar\'s Office. Your Claim Number and QR Code will appear here automatically once marked Ready for Claim.'));
  }
  return card;
}

function bindList(list) {
  if (list.dataset.pickupBound) return;
  list.dataset.pickupBound = 'true';
  list.addEventListener('click', async (event) => {
    if (event.target.closest('[data-pickup-sync]')) {
      event.preventDefault();
      window.dispatchEvent(new CustomEvent('cmdi:student-sync-request'));
      return;
    }
    const button = event.target.closest('[data-pickup-request-id]');
    if (!button || button.disabled) return;
    const card = button.closest('.pickup-request-card');
    const container = card.querySelector('[data-pickup-pass]');
    button.disabled = true;
    button.textContent = 'Loading pass…';
    try {
      const pass = await apiRequest('/student/requests/' + encodeURIComponent(button.dataset.pickupRequestId) + '/pickup-pass');
      const qr = element('div', 'pickup-qr');
      if (window.QRCode) new QRCode(qr, { text: pass.qrPayload, width: 320, height: 320, correctLevel: QRCode.CorrectLevel.M });
      else qr.textContent = 'QR code library unavailable. Use claim number ' + pass.claimCode;
      const details = element('div', 'pickup-pass-details');
      details.append(element('h4', 'card-title', pass.documentName), element('p', 'claim-number', 'Claim Number: ' + pass.claimCode), element('p', 'card-description', 'Release window: ' + (pass.releaseWindow || 'Not assigned')));
      container.replaceChildren(qr, details);
      container.classList.remove('hidden');
      button.textContent = 'Refresh Claim Number & QR Code';
    } catch (error) {
      container.className = 'error-state';
      container.textContent = error.message || 'The pickup pass could not be loaded.';
      container.classList.remove('hidden');
      button.textContent = 'Try again';
    } finally {
      button.disabled = false;
    }
  });
}

export function renderPickup(requests = []) {
  const state = document.getElementById('pickup-state');
  const list = document.getElementById('pickup-list');
  const current = requests.find((request) => request.workflow_stage !== 'RELEASED') || requests[0];
  list.replaceChildren();
  if (!current) {
    state.className = 'empty-state';
    state.textContent = 'Your pickup status will appear here after you submit a document request.';
    return;
  }
  state.className = 'card-description';
  state.textContent = 'Live request status from CMDI shared records.';
  list.append(renderCard(current));
  bindList(list);
}

export function setPickupLoading() {
  const state = document.getElementById('pickup-state');
  state.className = 'loading-state';
  state.textContent = 'Checking requests…';
}

export function showPickupError(error) {
  const state = document.getElementById('pickup-state');
  state.className = 'error-state';
  state.textContent = error?.message || 'Pickup status could not be loaded.';
}
