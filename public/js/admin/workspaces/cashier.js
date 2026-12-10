import { apiRequest } from '../api.js';
import { clearanceTable, bindClearanceActions, escapeHtml, filterUnresolvedClearances, filterWorkspaceToActiveStudents, formatDate, money, setNotice, sortRequestsFifo, statusBadge } from '../workspace-ui.js';

export const title = 'Cashier / Finance';
export const subtitle = 'Tuition and clearance work alongside payment-slip verification.';
let currentProofUrl = null;

function cents(value) {
  const text = String(value ?? '');
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(text)) return NaN;
  return Math.round(Number(text) * 100);
}

function render(container, data) {
  const clearances = sortRequestsFifo(filterUnresolvedClearances(data.queues?.clearance || []));
  const payments = sortRequestsFifo((data.queues?.paymentVerification || []).filter((request) => !request.payment_verified && request.payment_status !== 'VERIFIED'));
  const verifiedPayments = data.queues?.verifiedPayments || [];
  container.innerHTML =
    '<p class="workspace-alert callout hidden" role="status" aria-live="polite"></p>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Finance clearance queue</h2><p class="panel-description">Approve or hold the Cashier / Finance signatory record.</p></div><span class="role-pill">' + clearances.length + ' records</span></header>' +
    '<div class="table-toolbar"><label class="checkbox-field"><input type="checkbox" data-clearance-select-all> Select all eligible</label><button class="button button-primary button-small" type="button" data-clearance-bulk>Bulk Approve / Clear</button></div>' +
    '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col"><span class="sr-only">Select</span></th><th scope="col">Student</th><th scope="col">ID</th><th scope="col">Level</th><th scope="col">Document Type</th><th scope="col">Status</th><th scope="col">Deficiency remarks</th><th scope="col">Updated</th><th scope="col">Actions</th></tr></thead><tbody>' + clearanceTable(clearances) + '</tbody></table></div></section>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Payment Slip &amp; Receipt verification</h2><p class="panel-description">Review the proof and match the received amount to the server-calculated total.</p></div><span class="role-pill">' + payments.length + ' waiting</span></header>' +
    (payments.length ? '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">Tracking code</th><th scope="col">Student</th><th scope="col">Document / quantity</th><th scope="col">Server total</th><th scope="col">Submitted payment</th><th scope="col">Proof</th><th scope="col">Verify amount</th><th scope="col">Actions</th></tr></thead><tbody>' +
      payments.map((request) => '<tr data-payment-row="' + escapeHtml(request.id) + '" data-expected-cents="' + cents(request.computed_total_fee) + '">' +
        '<td class="nowrap">' + escapeHtml(request.tracking_code) + '</td><td>' + escapeHtml(request.full_name) + '<br><span class="account-label">' + escapeHtml(request.school_or_emp_id) + '</span></td>' +
        '<td>' + escapeHtml(request.document_name) + '<br><span class="account-label">Quantity: ' + escapeHtml(request.quantity) + '</span></td><td class="nowrap"><strong>' + money(request.computed_total_fee) + '</strong><br><span class="account-label">Stamp ' + money(request.doc_stamp_fee) + '</span></td>' +
        '<td class="nowrap">' + money(request.amount_paid) + '<br><span class="account-label">' + escapeHtml(request.payment_method || '—') + ' · Ref: ' + escapeHtml(request.payment_reference || '—') + '<br>' + escapeHtml(formatDate(request.payment_submitted_at)) + '</span></td>' +
        '<td>' + (request.has_payment_proof ? '<button class="button button-secondary button-small" type="button" data-payment-action="proof" data-request-id="' + escapeHtml(request.id) + '">View Receipt / Proof</button>' : '<span class="status-badge status-hold">Missing proof</span>') + '</td>' +
        '<td><label class="sr-only" for="amount-' + escapeHtml(request.id) + '">Received amount for ' + escapeHtml(request.tracking_code) + '</label><input id="amount-' + escapeHtml(request.id) + '" class="compact-input payment-amount" type="number" min="0" step="0.01" inputmode="decimal" value="' + escapeHtml(request.amount_paid ?? '') + '" aria-label="Received amount for ' + escapeHtml(request.tracking_code) + '"></td>' +
        '<td class="cell-actions"><button class="button button-success button-small" type="button" data-payment-action="verify" data-request-id="' + escapeHtml(request.id) + '"' + (request.has_payment_proof ? '' : ' disabled') + '>Verify Payment</button><button class="button button-danger button-small" type="button" data-payment-action="reject" data-request-id="' + escapeHtml(request.id) + '">Reject / Request Re-upload</button></td></tr>').join('') +
      '</tbody></table></div>' : '<div class="state state-empty">No payment slips are waiting for verification.</div>') +
    '</section>' +
    '<section class="panel verified-payments-panel"><header class="panel-header"><div><h2 class="panel-title">Verified Payments</h2><p class="panel-description">Completed payment checks, shown for reference.</p></div><span class="role-pill">' + verifiedPayments.length + ' verified</span></header>' +
    (verifiedPayments.length ? '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">Tracking code</th><th scope="col">Student</th><th scope="col">Document</th><th scope="col">Status</th><th scope="col">Verified amount</th><th scope="col">Verified at</th></tr></thead><tbody>' +
      verifiedPayments.map((request) => '<tr>' +
        '<td class="nowrap">' + escapeHtml(request.tracking_code) + '</td><td>' + escapeHtml(request.full_name) + '<br><span class="account-label">' + escapeHtml(request.school_or_emp_id) + '</span></td>' +
        '<td>' + escapeHtml(request.document_name) + '</td><td>' + statusBadge('VERIFIED') + '</td><td class="nowrap">' + money(request.verified_amount ?? request.computed_total_fee) + '</td><td class="nowrap">' + escapeHtml(formatDate(request.verified_at)) + '</td></tr>').join('') +
      '</tbody></table></div>' : '<div class="state state-empty">No payments have been verified yet.</div>') + '</section>';
  bindClearanceActions(container, {
    templates: ['Unsettled finance balance', 'Unpaid institutional fee', 'Other finance deficiency — add details below'],
    reload: () => load(container),
  });
  bindProofDialog();
  if (!container.dataset.cashierBound) {
    container.dataset.cashierBound = 'true';
    container.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-payment-action]');
      if (!button) return;
      const row = button.closest('[data-payment-row]');
      if (button.dataset.paymentAction === 'proof') {
        await openProof(button.dataset.requestId);
        return;
      }
      const action = button.dataset.paymentAction;
      const received = row.querySelector('.payment-amount').value;
      const expected = Number(row.dataset.expectedCents);
      if (action === 'verify') {
        if (!Number.isFinite(cents(received)) || cents(received) !== expected) {
          setNotice(container, 'The received amount must match the computed total of ' + money(expected / 100) + '.', 'error');
          row.querySelector('.payment-amount').focus();
          return;
        }
      }
      let remarks = '';
      if (action === 'reject') {
        remarks = window.prompt('Explain what needs correction so the student can re-upload the payment proof:') || '';
        if (!remarks.trim()) { setNotice(container, 'Remarks are required to request a re-upload.', 'error'); return; }
      }
      button.disabled = true;
      try {
        const verifiedAt = new Date();
        const body = action === 'verify'
          ? { payment_verified: true, payment_status: 'VERIFIED', workflow_stage: 'PROCESSING', amount_received: received }
          : { payment_verified: false, remarks };
        await apiRequest('/staff/requests/' + encodeURIComponent(button.dataset.requestId), { method: 'PATCH', body });
        await load(container);
        setNotice(container, action === 'verify'
          ? 'Verified ' + money(cents(received) / 100) + ' for request ' + button.dataset.requestId + ' (' + row.querySelector('.nowrap').textContent.trim() + ') — ' + row.querySelectorAll('td')[1].childNodes[0].textContent.trim() + ' at ' + formatDate(verifiedAt) + '.'
          : 'Payment marked for correction.', 'success');
      } catch (error) {
        setNotice(container, error.message || 'Payment status could not be updated.', 'error');
        button.disabled = false;
      }
    });
  }
}

function bindProofDialog() {
  const dialog = document.getElementById('proof-dialog');
  if (dialog.dataset.bound) return;
  dialog.dataset.bound = 'true';
  document.getElementById('close-proof').addEventListener('click', (event) => {
    event.preventDefault();
    dialog.close();
  });
  dialog.addEventListener('close', () => {
    if (currentProofUrl) URL.revokeObjectURL(currentProofUrl);
    currentProofUrl = null;
    document.getElementById('proof-content').replaceChildren();
  });
}

async function openProof(requestId) {
  const dialog = document.getElementById('proof-dialog');
  const content = document.getElementById('proof-content');
  content.replaceChildren();
  content.textContent = 'Loading proof of payment…';
  dialog.showModal();
  try {
    const blob = await apiRequest('/staff/requests/' + encodeURIComponent(requestId) + '/files/payment_proof', { responseType: 'blob' });
    if (!dialog.open) return;
    if (currentProofUrl) URL.revokeObjectURL(currentProofUrl);
    currentProofUrl = URL.createObjectURL(blob);
    content.replaceChildren();
    if (blob.type === 'application/pdf') {
      const frame = document.createElement('iframe');
      frame.className = 'proof-frame';
      frame.title = 'Uploaded proof of payment';
      frame.setAttribute('sandbox', 'allow-same-origin');
      frame.src = currentProofUrl;
      content.append(frame);
    } else {
      const image = document.createElement('img');
      image.src = currentProofUrl;
      image.alt = 'Uploaded proof of payment';
      image.className = 'proof-image';
      content.append(image);
    }
  } catch (error) {
    if (dialog.open) content.textContent = error.message || 'The proof of payment could not be loaded.';
  }
}

async function load(container) {
  try {
    const data = await apiRequest('/staff/workspace');
    if (data.role !== 'Cashier / Finance') throw new Error('This queue is not assigned to the signed-in role.');
    render(container, await filterWorkspaceToActiveStudents(data));
  } catch (error) {
    container.innerHTML = '<div class="panel"><div class="state state-error" role="alert">' + escapeHtml(error.message || 'Finance workspace could not be loaded.') + '</div></div>';
  }
}

export function mount(container, workspace) {
  if (workspace.role !== 'Cashier / Finance') throw new Error('Finance workspace role mismatch.');
  const content = document.createElement('div');
  content.className = 'cashier-workspace-content';
  container.replaceChildren(content);
  render(content, workspace);
}
