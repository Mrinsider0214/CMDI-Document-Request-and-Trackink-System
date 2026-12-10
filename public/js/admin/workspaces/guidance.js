import { apiRequest, getSessionUser } from '../api.js';
import { submitSignatoryHumanReview, getActiveStudentDirectory, filterToActiveStudents } from '../../guidanceClearanceClient.js';
import { syncHumanClearanceDecision } from '../../local-demo-store.js';
import { clearanceTable, bindClearanceActions, escapeHtml, filterUnresolvedClearances, formatDate, setNotice, sortRequestsFifo, statusBadge } from '../workspace-ui.js';

export const title = 'Guidance Counselor';
export const subtitle = 'Guidance clearance decisions and Good Moral Certificate processing.';

function render(container, data) {
  const activeStudents = data.queues?.activeStudents || [];
  const clearances = sortRequestsFifo(filterUnresolvedClearances(filterToActiveStudents(data.queues?.clearance || [], activeStudents)));
  const goodMoral = sortRequestsFifo(filterToActiveStudents(data.queues?.goodMoralProcessing || [], activeStudents));
  container.innerHTML =
    '<p class="workspace-alert callout hidden" role="status" aria-live="polite"></p>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Guidance clearance queue</h2><p class="panel-description">Approve or place a documented hold on Guidance Counselor clearance records.</p></div><span class="role-pill">' + clearances.length + ' records</span></header>' +
    '<div class="table-toolbar"><label class="checkbox-field"><input type="checkbox" data-clearance-select-all> Select all eligible</label><button class="button button-primary button-small" type="button" data-clearance-bulk>Bulk Approve / Clear</button><input type="search" data-clearance-filter placeholder="Search name or ID" aria-label="Search guidance clearance records"></div>' +
    '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col"><span class="sr-only">Select</span></th><th scope="col">Student</th><th scope="col">ID</th><th scope="col">Level</th><th scope="col">Document Type</th><th scope="col">Status</th><th scope="col">Deficiency remarks</th><th scope="col">Updated</th><th scope="col">Actions</th></tr></thead><tbody id="guidance-clearance-rows">' + clearanceTable(clearances) + '</tbody></table></div></section>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">AI Guidance review queue</h2><p class="panel-description">Review escalated guidance decisions.</p></div></header><div data-ai-guidance-queue><div class="loading-state">Loading review queue…</div></div></section>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Good Moral Certificate queue</h2><p class="panel-description">Start document preparation after payment has been verified. The document is printable when ready for claim.</p></div><span class="role-pill">' + goodMoral.length + ' requests</span></header>' +
    (goodMoral.length ? '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">Tracking code</th><th scope="col">Student</th><th scope="col">ID</th><th scope="col">Stage</th><th scope="col">Submitted</th><th scope="col">Payment</th><th scope="col">Action</th></tr></thead><tbody>' +
      goodMoral.map((request) => {
        const canProcess = request.workflow_stage === 'PAYMENT_VERIFICATION' && Boolean(Number(request.payment_verified));
        return '<tr><td class="nowrap">' + escapeHtml(request.tracking_code) + '</td><td>' + escapeHtml(request.full_name) + '</td><td class="nowrap">' + escapeHtml(request.school_or_emp_id) + '</td><td>' + statusBadge(request.workflow_stage) + '</td><td class="nowrap">' + escapeHtml(formatDate(request.created_at)) + '</td><td>' + (request.payment_verified ? statusBadge('VERIFIED') : statusBadge('PENDING')) + '</td><td class="cell-actions">' +
          (canProcess ? '<button type="button" class="button button-primary button-small" data-process-good-moral="' + escapeHtml(request.id) + '">Start processing</button>' : '<span class="account-label">Awaiting payment verification</span>') + '</td></tr>';
      }).join('') + '</tbody></table></div>' : '<div class="state state-empty">No Good Moral requests are waiting for processing.</div>') +
    '</section>';

  bindClearanceActions(container, {
    templates: ['Pending guidance requirement', 'Required counseling follow-up', 'Other deficiency — add details below'],
    reload: () => load(container),
  });
  loadAiGuidanceQueue(container, activeStudents);
  if (!container.dataset.guidanceBound) {
    container.dataset.guidanceBound = 'true';
    container.addEventListener('input', (event) => {
      if (!event.target.matches('[data-clearance-filter]')) return;
      const term = event.target.value.trim().toLowerCase();
      container.querySelectorAll('#guidance-clearance-rows tr').forEach((row) => {
        row.hidden = term && !row.textContent.toLowerCase().includes(term);
      });
    });
    container.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-process-good-moral]');
      if (!button) return;
      button.disabled = true;
      try {
        await apiRequest('/staff/requests/' + encodeURIComponent(button.dataset.processGoodMoral), {
          method: 'PATCH', body: { workflow_stage: 'PROCESSING' },
        });
        setNotice(container, 'Good Moral Certificate processing has started.', 'success');
        await load(container);
      } catch (error) {
        setNotice(container, error.message || 'The request could not be moved into processing.', 'error');
        button.disabled = false;
      }
    });
  }
}

async function loadAiGuidanceQueue(container, activeStudents = null) {
  const target = container.querySelector('[data-ai-guidance-queue]');
  if (!target) return;
  if (!target.dataset.reviewBound) {
    target.dataset.reviewBound = 'true';
    target.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-ai-review]');
      if (!button) return;
      const items = target.guidanceQueueItems || [];
      const item = items[Number(button.dataset.index)];
      if (!item) return;
      button.disabled = true;
      try {
        const user = getSessionUser();
        const decision = button.dataset.aiReview;
        const reviewedBy = user?.fullName || 'Guidance Counselor';
        const notes = decision === 'APPROVED' ? 'Approved after counselor review.' : 'Rejected after counselor review.';
        await submitSignatoryHumanReview({
          signatory_role: 'GUIDANCE',
          request_id: item.request_id,
          student_id: item.student_id,
          decision,
          reviewed_by: reviewedBy,
          notes,
        });
        await syncHumanClearanceDecision({
          requestId: item.request_id,
          studentId: item.student_id,
          signatoryRole: 'Guidance Counselor',
          decision,
          reviewedBy,
          reviewerId: user?.id,
          notes,
        });
        items.splice(Number(button.dataset.index), 1);
        await loadAiGuidanceQueue(container, activeStudents);
      } catch (error) {
        setNotice(container, error.message || 'The Guidance review could not be submitted.', 'error');
        button.disabled = false;
      }
    });
  }
  try {
    const response = await fetch('/api/clearance/guidance/review-queue');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { items = [] } = await response.json();
    const directory = activeStudents || await getActiveStudentDirectory();
    const visibleItems = filterToActiveStudents(items, directory);
    purgeGuidanceCache(directory);
    target.guidanceQueueItems = visibleItems;
    target.innerHTML = visibleItems.length ? '<div class="table-wrap"><table class="data-table"><thead><tr><th>Request</th><th>Student ID</th><th>Reasons</th><th>Actions</th></tr></thead><tbody>' + visibleItems.map((item, index) =>
      '<tr data-ai-review-row="' + index + '"><td>' + escapeHtml(item.request_id) + '</td><td>' + escapeHtml(item.student_id) + '</td><td>' + escapeHtml((item.reasons || []).join(' · ')) + '</td><td class="cell-actions"><button type="button" class="button button-primary button-small" data-ai-review="APPROVED" data-index="' + index + '">Approve</button> <button type="button" class="button button-secondary button-small" data-ai-review="REJECTED" data-index="' + index + '">Reject</button></td></tr>'
    ).join('') + '</tbody></table></div>' : '<div class="state state-empty">No escalated decisions are waiting for review.</div>';
  } catch (error) {
    target.innerHTML = '<div class="state state-error">' + escapeHtml(error.message || 'Review queue could not be loaded.') + '</div>';
  }
}

function purgeGuidanceCache(activeStudents) {
  const key = 'cmdi_guidance_clearance_cache';
  try {
    const cache = JSON.parse(localStorage.getItem(key) || '{}');
    const keep = new Set(activeStudents.map((student) => String(student.student_id || student.school_or_emp_id || '').trim().toUpperCase()).filter(Boolean));
    const keepEmails = new Set(activeStudents.map((student) => String(student.institutional_email || student.email || '').trim().toLowerCase()).filter(Boolean));
    for (const [requestId, item] of Object.entries(cache)) {
      const studentId = String(item.student_id || item.studentId || item.evaluation?.student_id || '').trim().toUpperCase();
      const email = String(item.email || item.evaluation?.email || '').trim().toLowerCase();
      if ((studentId && !keep.has(studentId)) || (email && !keepEmails.has(email))) delete cache[requestId];
    }
    localStorage.setItem(key, JSON.stringify(cache));
  } catch { /* The active directory filter still hides orphaned cached entries. */ }
}

async function load(container) {
  try {
    const data = await apiRequest('/staff/workspace');
    if (data.role !== 'Guidance Counselor') throw new Error('This queue is not assigned to the signed-in role.');
    data.queues ||= {};
    data.queues.activeStudents = await getActiveStudentDirectory();
    render(container, data);
  } catch (error) {
    container.innerHTML = '<div class="panel"><div class="state state-error" role="alert">' + escapeHtml(error.message || 'Guidance workspace could not be loaded.') + '</div></div>';
  }
}

export function mount(container, workspace) {
  if (workspace.role !== 'Guidance Counselor') throw new Error('Guidance workspace role mismatch.');
  render(container, workspace);
}
