import { apiRequest, getOfficeHoursNotice } from './api.js';
import { renderClearanceCards } from './clearance.js';

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const ALLOWED_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
const STEPS = ['Choose a document.', 'Review clearance requirements.', 'Review fees and upload proof of payment.', 'Choose who will collect it.'];
const SIGNATORIES = ['Guidance Counselor', 'Librarian', 'OSAS', 'Research', 'Cashier / Finance', 'Program Head', 'Registrar'];
const CLEARANCE_WARNING = 'You can proceed to the next step only after all signatories have signed off on your clearance.';

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

function money(value) {
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(Number(value || 0));
}

function formatFee(document, quantity) {
  const feeUnit = document.fee_unit;
  const unit = Number(document.fee_amount || 0);
  const effectiveQuantity = feeUnit === 'FLAT' ? 1 : quantity;
  const base = feeUnit === 'NONE' ? 0 : feeUnit === 'FLAT' ? unit : unit * effectiveQuantity;
  const stamp = Number(document.doc_stamp_fee || 0) > 0 ? 30 : 0;
  return { quantity: effectiveQuantity, base, stamp, total: base + stamp, noFee: feeUnit === 'NONE' };
}

function selectedFile(input) {
  return input.files?.[0] || null;
}

function validateFile(input, label) {
  const file = selectedFile(input);
  if (!file) return label + ' is required.';
  const extension = file.name.split('.').pop().toLowerCase();
  const validExtension = ['pdf', 'jpg', 'jpeg', 'png'].includes(extension);
  if (!validExtension || !ALLOWED_TYPES.has(file.type)) return label + ' must be a PDF, JPG, or PNG file.';
  if (file.size > MAX_FILE_SIZE) return label + ' must be 5 MB or smaller.';
  return '';
}

export async function initWizard({ getClearances, getActiveRequest, onRequestCreated, onDraftStarted, onClearanceEvaluation }) {
  const state = document.getElementById('wizard-state');
  const form = document.getElementById('request-form');
  const select = document.getElementById('document-id');
  const quantity = document.getElementById('quantity');
  const steps = [...document.querySelectorAll('[data-wizard-step]')];
  const progress = [...document.querySelectorAll('#wizard-progress li')];
  const backButton = document.getElementById('wizard-back');
  const nextButton = document.getElementById('wizard-next');
  const submitButton = document.getElementById('wizard-submit');
  const representativeUploads = document.getElementById('representative-uploads');
  const message = document.getElementById('wizard-message');
  let catalog = [];
  let activeStep = 1;
  let submitted = false;
  let paymentSubmitted = false;
  let clearanceToastTimer;
  let resumedRequestId = null;
  const WIZARD_STATE_KEY = 'cmdi.student.wizard-step';
  let wizardStep = 1;

  const setMessage = (text, isError = true) => {
    message.textContent = text || '';
    message.style.color = isError ? 'var(--color-crimson-800)' : 'var(--color-emerald-800)';
  };
  const currentDocument = () => catalog.find((document) => String(document.id) === select.value);
  const clearances = () => typeof getClearances === 'function' ? getClearances() || [] : [];
  const blockersFor = () => {
    const selected = currentDocument();
    const roles = selected?.required_signatories || (selected?.clearance_tier === 'DIPLOMA' ? ['Cashier / Finance', 'Registrar'] : selected?.clearance_tier === 'NONE' ? [] : SIGNATORIES);
    const records = new Map(clearances().map((record) => [record.signatory_role, record]));
    return roles
      .filter((role) => !['CLEARED', 'APPROVED'].includes(String(records.get(role)?.status || 'PENDING').trim().toUpperCase().replaceAll('_', ' ')))
      .map((role) => ({ role, status: records.get(role)?.status || 'PENDING', remarks: records.get(role)?.remarks || '' }));
  };

  function resolveWizardStep(request) {
    if (!request) return 1;
    const stage = String(request.workflow_stage || request.status || '').trim().toUpperCase().replaceAll(' ', '_');
    // A draft can have PAYMENT_VERIFICATION as its placeholder workflow stage
    // for Tier 3 documents. It is still at payment until payment is submitted.
    if (request.is_draft || request.clearance_session) {
      if (request.clearance_tier === 'NONE' || requestClearanceComplete(request)) return 3;
      return 2;
    }
    if (request.payment_submitted || request.payment_submitted_at || request.payment_proof_ref || request.payment_proof
      || ['PENDING_VERIFICATION', 'PENDING_PAYMENT_VERIFICATION', 'PAYMENT_VERIFICATION', 'VERIFIED', 'PAID'].includes(String(request.payment_status || '').toUpperCase())
      || ['PAYMENT_VERIFICATION', 'PROCESSING', 'READY_FOR_PICKUP', 'READY_FOR_CLAIM', 'RELEASED'].includes(stage)) return 4;
    if (request.clearance_tier === 'NONE' || requestClearanceComplete(request)) return 3;
    return 2;
  }

  function requestClearanceComplete(request) {
    const required = request.required_signatories || [];
    if (!required.length) return false;
    const records = new Map(clearances().map((record) => [record.signatory_role, record]));
    return required.every((role) => ['CLEARED', 'APPROVED'].includes(String(records.get(role)?.status || '').toUpperCase()));
  }

  function persistWizardStep(step, request = getActiveRequest?.()) {
    wizardStep = step;
    try { localStorage.setItem(WIZARD_STATE_KEY, JSON.stringify({ requestId: request?.id ?? null, wizard_step: step })); } catch { /* Storage is optional; the request remains authoritative. */ }
    if (request) request.wizard_step = step;
  }

  function clearClearanceWarning() {
    const inline = documentObject('wizard-clearance-alert');
    const toast = documentObject('wizard-clearance-toast');
    inline.textContent = '';
    inline.classList.add('hidden');
    toast.textContent = '';
    toast.classList.add('hidden');
    window.clearTimeout(clearanceToastTimer);
  }

  function showClearanceWarning(blockers) {
    const detail = CLEARANCE_WARNING + ' Remaining: ' + blockers.map(({ role }) => role).join(', ') + '.';
    const inline = documentObject('wizard-clearance-alert');
    const toast = documentObject('wizard-clearance-toast');
    inline.textContent = detail;
    inline.classList.remove('hidden');
    toast.textContent = detail;
    toast.classList.remove('hidden');
    window.clearTimeout(clearanceToastTimer);
    clearanceToastTimer = window.setTimeout(() => toast.classList.add('hidden'), 7000);
    inline.focus();
  }

  function renderEstimate() {
    const container = currentDocument();
    const target = documentObject('fee-estimate');
    if (!container) {
      target.textContent = 'Select a document to see the estimated fee.';
      return;
    }
    const count = Number(quantity.value || 1);
    const fee = formatFee(container, Number.isInteger(count) && count > 0 ? count : 1);
    quantity.readOnly = container.fee_unit === 'FLAT';
    if (quantity.readOnly) quantity.value = '1';
    target.replaceChildren();
    const lines = [
      [fee.noFee ? 'Base fee · No fee specified' : 'Base fee', fee.noFee ? 'No fee specified' : money(fee.base)],
      ['Documentary stamp · once per request', fee.stamp ? money(fee.stamp) : 'Not applicable'],
      ['Estimated total', money(fee.total)],
      ['Document status', 'Printable when ready for claim'],
    ];
    for (const [label, value] of lines) {
      const row = document.createElement('div');
      row.className = 'fee-row';
      const left = document.createElement('span');
      const right = document.createElement('strong');
      left.textContent = label;
      right.textContent = value;
      row.append(left, right);
      target.append(row);
    }
  }

  function documentObject(id) {
    return document.getElementById(id);
  }

  function renderPrerequisite() {
    const selected = currentDocument();
    const description = documentObject('prerequisite-message');
    const list = documentObject('prerequisite-blockers');
    list.className = 'status-list clearance-list';
    list.innerHTML = renderClearanceCards(clearances(), { roles: selected?.required_signatories || SIGNATORIES });
    if (!selected) {
      description.textContent = 'Choose a document to check whether clearance is required.';
      return blockersFor(null);
    }
    if (selected.clearance_tier === 'NONE') {
      description.textContent = 'This document does not require clearance. Continue directly to payment.';
      list.innerHTML = '<li class="state state-empty">Not Required</li>';
      progress[1]?.classList.add('is-complete');
      progress[1]?.classList.add('is-not-required');
      if (progress[1]) progress[1].textContent = '2 · Clearance (Not Required)';
      return [];
    }
    if (progress[1]) { progress[1].textContent = '2 · Clearance'; progress[1].classList.remove('is-not-required'); }
    const blockers = blockersFor(selected);
    if (!blockers.length) {
      description.textContent = 'All ' + (selected.required_signatories?.length || 7) + ' required signatories are cleared. You may continue.';
      return [];
    }
    description.textContent = 'This document requires ' + (selected.required_signatories?.length || 7) + ' signatories to be CLEARED before you can continue.';
    return blockers;
  }

  function renderFeeSummary() {
    const selected = currentDocument();
    const target = documentObject('fee-summary');
    target.replaceChildren();
    if (!selected) return;
    const fee = formatFee(selected, Number(quantity.value || 1));
    const rows = [
      [fee.noFee ? 'Base fee · No fee specified' : 'Base fee', fee.noFee ? 'No fee specified' : money(fee.base)],
      ['Quantity', String(fee.quantity)],
      ['Documentary stamp', fee.stamp ? money(fee.stamp) + ' · charged once' : 'Not applicable'],
      ['Estimated total', money(fee.total)],
    ];
    for (const [label, value] of rows) {
      const line = document.createElement('div');
      line.className = 'fee-row' + (label === 'Estimated total' ? ' fee-row-total' : '');
      const title = document.createElement('span');
      const amount = document.createElement('strong');
      title.textContent = label;
      amount.textContent = value;
      line.append(title, amount);
      target.append(line);
    }
  }

  function showStep(index) {
    const stepIndex = Math.max(1, Math.min(4, Number(index) || 1));
    index = stepIndex;
    activeStep = index;
    persistWizardStep(index);
    steps.forEach((step) => step.classList.toggle('is-active', Number(step.dataset.wizardStep) === index));
    progress.forEach((item, stepIndex) => {
      item.classList.toggle('is-complete', stepIndex + 1 < index);
      if (stepIndex + 1 === index) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    });
    backButton.disabled = index === 1;
    nextButton.textContent = index === 2 ? 'Next: Proceed to Payment →' : index === 3 ? 'Next: Claiming →' : 'Next';
    nextButton.classList.toggle('hidden', index === 4);
    submitButton.classList.toggle('hidden', index !== 4);
    documentObject('wizard-help').textContent = 'Step ' + index + ' of 4 · ' + STEPS[index - 1];
    setMessage('');
    if (index === 2) {
      renderPrerequisite();
      const request = getActiveRequest?.();
      const selected = currentDocument();
      if (request && selected) void onClearanceEvaluation?.(request, selected);
    }
    if (index === 3) {
      renderFeeSummary();
      const officeNotice = documentObject('payment-office-hours-notice');
      if (officeNotice) {
        officeNotice.textContent = getOfficeHoursNotice('payment');
        officeNotice.classList.remove('hidden');
      }
    } else {
      documentObject('payment-office-hours-notice')?.classList.add('hidden');
    }
  }

  function resumeActiveRequest(request) {
    if (!request || !catalog.length) return;
    // A dashboard refresh can complete after the payment POST and still carry
    // the pre-payment draft. Keep the just-submitted request on Claiming until
    // the user starts a new request.
    if (paymentSubmitted) {
      showStep(4);
      return;
    }
    resumedRequestId = String(request.id ?? request.tracking_code ?? '');
    const documentId = String(request.document_id ?? '');
    if ([...select.options].some((option) => option.value === documentId)) select.value = documentId;
    quantity.value = String(request.quantity || 1);
    documentObject('request-purpose').value = request.purpose || '';
    renderEstimate();
    form.classList.remove('hidden');
    state.className = 'loading-state hidden';
    submitted = false;
    const completion = ['RELEASED', 'CANCELLED', 'CANCELED'].includes(String(request.workflow_stage || request.status || '').toUpperCase().replaceAll(' ', '_'));
    if (completion) { showStep(1); return; }
    showStep(resolveWizardStep(request));
  }

  function validateRepresentative() {
    const mode = form.querySelector('[name="claiming_mode"]:checked')?.value;
    if (mode !== 'REPRESENTATIVE') return '';
    const items = [
      [documentObject('auth-letter'), 'Signed authorization letter'],
      [documentObject('representative-id'), 'Representative ID'],
      [documentObject('student-id'), 'Student ID'],
    ];
    for (const [input, label] of items) {
      const problem = validateFile(input, label);
      if (problem) return problem;
    }
    return '';
  }

  function resetDraft() {
    resumedRequestId = null;
    paymentSubmitted = false;
    form.reset();
    select.value = '';
    quantity.value = '1';
    setMessage('');
    clearClearanceWarning();
    representativeUploads.classList.add('hidden');
    ['auth-letter', 'representative-id', 'student-id'].forEach((id) => {
      documentObject(id).required = false;
    });
    documentObject('wizard-state').className = 'loading-state hidden';
    documentObject('wizard-state').textContent = '';
    documentObject('payment-slip').replaceChildren();
    documentObject('fee-summary').replaceChildren();
    form.classList.remove('hidden');
    submitted = false;
    showStep(1);
    renderEstimate();
  }

  function renderSlip(slip, request) {
    state.className = 'payment-slip is-visible';
    state.innerHTML = '<h3>Digital Finance Payment Slip</h3>' +
      '<p><strong>Tracking code:</strong> ' + escapeHtml(request.trackingCode) + '</p>' +
      '<p><strong>Document:</strong> ' + escapeHtml(slip.documentName) + '</p>' +
      '<p><strong>Quantity:</strong> ' + escapeHtml(slip.quantity) + '</p>' +
      '<div class="fee-summary">' + (slip.breakdown || []).map((line) =>
        '<div class="fee-row"><span>' + escapeHtml(line.description) + '</span><strong>' + money(line.amount) + '</strong></div>').join('') +
      '<div class="fee-row fee-row-total"><span>Total due</span><strong>' + money(slip.total) + '</strong></div></div>' +
      '<p>Payment status: pending verification</p>' +
      '<button class="button button-secondary" type="button" id="print-slip">Print payment slip</button>' +
      '<button class="button button-primary" type="button" id="new-request">Create another request</button>';
    documentObject('print-slip').addEventListener('click', () => window.print());
    documentObject('new-request').addEventListener('click', () => {
      resetDraft();
      select.focus();
    });
  }

  try {
    const data = await apiRequest('/documents');
    catalog = data.documents || [];
    for (const item of catalog) select.add(new Option(item.name, String(item.id)));
    state.classList.add('hidden');
    form.classList.remove('hidden');
    renderEstimate();
    resumeActiveRequest(getActiveRequest?.());
  } catch (error) {
    state.className = 'error-state';
    state.textContent = error.message || 'The document catalog could not be loaded.';
    return;
  }

  select.addEventListener('change', async () => {
    renderEstimate();
    if (select.value) {
      try {
        await apiRequest('/student/requests/draft', { method: 'POST', body: { document_id: select.value } });
        await onDraftStarted?.();
      } catch (error) { setMessage(error.message || 'The clearance request could not be started.'); }
    }
    renderPrerequisite();
  });
  quantity.addEventListener('input', () => {
    renderEstimate();
    if (activeStep === 3) renderFeeSummary();
  });
  form.querySelectorAll('[name="claiming_mode"]').forEach((radio) => radio.addEventListener('change', () => {
    const representative = form.querySelector('[name="claiming_mode"]:checked').value === 'REPRESENTATIVE';
    representativeUploads.classList.toggle('hidden', !representative);
    ['auth-letter', 'representative-id', 'student-id'].forEach((id) => {
      const input = documentObject(id);
      input.required = representative;
      if (!representative) input.value = '';
    });
  }));

  nextButton.addEventListener('click', async (event) => {
    event.preventDefault();
    if (activeStep === 2) return goToPayment();
    if (activeStep === 1) {
      const value = Number(quantity.value);
      if (!currentDocument()) return setMessage('Choose a document to continue.');
      if (!Number.isInteger(value) || value < 1 || value > 20) return setMessage('Quantity must be a whole number from 1 to 20.');
      if (currentDocument().clearance_tier === 'NONE') { renderPrerequisite(); return showStep(3); }
    }
    if (activeStep === 3) {
      if (!currentDocument()) return setMessage('Choose a document first.');
      if (!documentObject('payment-method').value || !documentObject('payment-reference').value.trim()) return setMessage('Enter your payment method and reference number.');
      const amount = Number(documentObject('amount-paid').value);
      if (!Number.isFinite(amount) || amount < 0) return setMessage('Enter a valid amount paid.');
      if (!documentObject('non-refundable').checked) return setMessage('Acknowledge the non-refundable policy before continuing.');
      const proofIssue = validateFile(documentObject('payment-proof'), 'Proof of payment');
      if (proofIssue) return setMessage(proofIssue);
      persistWizardStep(4);
      nextButton.disabled = true;
      setMessage('Submitting payment details…', false);
      try {
        await apiRequest('/student/requests/payment', { method: 'POST', body: new FormData(form) });
      } catch (error) {
        persistWizardStep(3);
        setMessage(error.message || 'Payment details could not be submitted.');
        nextButton.disabled = false;
        return;
      }
      paymentSubmitted = true;
      showStep(4);
      try { await onDraftStarted?.(); } catch { /* Payment is saved; a refresh failure must not rewind the wizard. */ }
      showStep(4);
      nextButton.disabled = false;
      return;
    }
    if (activeStep < 4) showStep(activeStep + 1);
  });
  backButton.addEventListener('click', () => { if (activeStep > 1) showStep(activeStep - 1); });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitted) return;
    if (activeStep !== 4) return setMessage('Complete the first three steps before submitting.');
    if (!currentDocument()) return setMessage('Choose a document before submitting.');
    const quantityValue = Number(quantity.value);
    if (!Number.isInteger(quantityValue) || quantityValue < 1 || quantityValue > 20) return setMessage('Quantity must be a whole number from 1 to 20.');
    const claimingMode = form.querySelector('[name="claiming_mode"]:checked')?.value;
    if (!['SELF', 'REPRESENTATIVE'].includes(claimingMode)) return setMessage('Choose who will collect the document.');
    if (!documentObject('non-refundable').checked) return setMessage('Acknowledge the non-refundable policy before submitting.');
    const proofIssue = validateFile(documentObject('payment-proof'), 'Proof of payment');
    if (proofIssue) return setMessage(proofIssue);
    const representativeIssue = validateRepresentative();
    if (representativeIssue) return setMessage(representativeIssue);
    const remainingClearances = blockersFor(currentDocument());
    if (remainingClearances.length) {
      renderPrerequisite();
      showClearanceWarning(remainingClearances);
      return;
    }
    submitButton.disabled = true;
    setMessage('Submitting your request…', false);
    try {
      persistWizardStep(4);
      const result = await apiRequest('/student/requests', { method: 'POST', body: new FormData(form) });
      submitted = true;
      if (result?.request) result.request.wizard_step = 4;
      await onRequestCreated?.(result);
    } catch (error) {
      if (error.code === 'CLEARANCE_INCOMPLETE') {
        renderPrerequisite();
        showClearanceWarning(error.details?.length ? error.details : blockersFor(currentDocument()));
      }
      setMessage(error.message || 'Your request could not be submitted.');
      if (error.details?.length) {
        const blockers = documentObject('prerequisite-blockers');
        blockers.replaceChildren(...error.details.map((entry) => {
          const item = document.createElement('li');
          item.className = 'clearance-item';
          item.textContent = entry.signatoryRole + ' · ' + (entry.status || 'PENDING') + (entry.remarks ? ' · ' + entry.remarks : '');
          return item;
        }));
      }
    } finally {
      submitButton.disabled = false;
    }
  });

  function goToPayment() {
    if (!currentDocument()) {
      setMessage('Choose a document in Step 1 before proceeding to payment.');
      return false;
    }
    if (currentDocument().clearance_tier === 'NONE') { renderPrerequisite(); showStep(3); return true; }
    const quantityValue = Number(quantity.value);
    if (!Number.isInteger(quantityValue) || quantityValue < 1 || quantityValue > 20) {
      setMessage('Quantity must be a whole number from 1 to 20.');
      return false;
    }
    const blockers = blockersFor(currentDocument());
    if (blockers.length) {
      renderPrerequisite();
      showClearanceWarning(blockers);
      return false;
    }
    clearClearanceWarning();
    showStep(3);
    const paymentHeading = documentObject('step-three-title');
    paymentHeading.scrollIntoView({ behavior: 'smooth', block: 'start' });
    paymentHeading.focus({ preventScroll: true });
    return true;
  }

  if (!getActiveRequest?.()) showStep(1);
  return {
    goToPayment,
    resumeActiveRequest,
    resetDraft,
    refreshClearances() { if (activeStep === 2) renderPrerequisite(); },
  };
}
