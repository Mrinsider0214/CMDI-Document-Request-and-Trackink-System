import { apiRequest } from '../api.js';
import { escapeHtml, formatDate, setNotice, statusBadge } from '../workspace-ui.js';

export const title = 'I.T.';
export const subtitle = 'System governance, cut-off configuration, account controls, and audit review.';

function renderBottlenecks(rows = []) {
  if (!rows.length) return '<div class="state state-empty">No clearance counts are available.</div>';
  return '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">Signatory</th><th scope="col">Status</th><th scope="col">Count</th></tr></thead><tbody>' +
    rows.map((row) => '<tr><td>' + escapeHtml(row.signatory_role) + '</td><td>' + statusBadge(row.status) + '</td><td><strong>' + escapeHtml(row.total) + '</strong></td></tr>').join('') +
    '</tbody></table></div>';
}

function renderDirectory(accounts = []) {
  if (!accounts.length) return '<div class="state state-empty">No accounts are listed.</div>';
  return '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">Name</th><th scope="col">Employee ID</th><th scope="col">Email</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead><tbody>' +
    accounts.map((account) => {
      const active = Boolean(Number(account.is_active));
      return '<tr><td><strong>' + escapeHtml(account.full_name) + '</strong></td><td class="nowrap">' + escapeHtml(account.school_or_emp_id) + '</td><td>' + escapeHtml(account.email) + '</td><td>' + escapeHtml(account.role) + '</td><td>' + statusBadge(active ? 'ACTIVE' : 'INACTIVE') + '</td><td><button class="button button-small ' + (active ? 'button-danger' : 'button-success') + '" type="button" data-account-id="' + escapeHtml(account.id) + '" data-account-active="' + active + '">' + (active ? 'Deactivate' : 'Activate') + '</button></td></tr>';
    }).join('') + '</tbody></table></div>';
}

function detailText(details) {
  if (details === null || details === undefined) return '—';
  try { return typeof details === 'string' ? details : JSON.stringify(details); }
  catch { return String(details); }
}

function renderAudit(entries = []) {
  if (!entries.length) return '<div class="state state-empty">No matching audit entries.</div>';
  return '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">When</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Target</th><th scope="col">Details</th></tr></thead><tbody>' +
    entries.map((entry) => '<tr><td class="nowrap">' + escapeHtml(formatDate(entry.created_at)) + '</td><td>' + escapeHtml(entry.actor_role || '—') + '<br><span class="account-label">' + escapeHtml(entry.actor_user_id || 'System') + '</span></td><td><strong>' + escapeHtml(entry.action) + '</strong></td><td>' + escapeHtml(entry.target_type) + ' · ' + escapeHtml(entry.target_id) + '</td><td class="audit-details">' + escapeHtml(detailText(entry.details)) + '</td></tr>').join('') +
    '</tbody></table></div>';
}

function render(container, workspace, accounts = [], audit = []) {
  const governance = workspace.systemGovernance || {};
  const settings = governance.settings || { cutoff_start: '08:30:00', cutoff_end: '12:00:00', peak_season_tor: 0 };
  const peak = Number(settings.peak_season_tor) === 1;
  container.innerHTML =
    '<p class="workspace-alert callout hidden" role="status" aria-live="polite"></p>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Cross-office clearance bottlenecks</h2><p class="panel-description">Counts by signatory and current clearance state.</p></div></header>' +
    renderBottlenecks(governance.bottlenecks) + '</section>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">TOR turnaround settings</h2><p class="panel-description">Peak-season mode changes the displayed TOR timeline and Registrar filter.</p></div></header><div class="panel-body"><div class="metric-grid">' +
    '<div class="metric-card"><span class="metric-value">15</span><span class="metric-label">Regular season · working days</span></div><div class="metric-card"><span class="metric-value">16–60</span><span class="metric-label">Peak season · working days</span></div><div class="metric-card"><span class="metric-value">₱135</span><span class="metric-label">Per page · same in either mode</span></div><div class="metric-card"><span class="metric-value">' + (peak ? 'Peak' : 'Regular') + '</span><span class="metric-label">Current display mode</span></div></div></div></section>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Cut-off &amp; peak-season controls</h2><p class="panel-description">Changes take effect for server-side request evaluations.</p></div></header><div class="panel-body"><form id="settings-form" class="inline-form">' +
    '<div class="field"><label for="cutoff-start">Cut-off start</label><input id="cutoff-start" name="cutoff_start" type="time" value="' + escapeHtml(String(settings.cutoff_start).slice(0, 5)) + '" required></div>' +
    '<div class="field"><label for="cutoff-end">Cut-off end</label><input id="cutoff-end" name="cutoff_end" type="time" value="' + escapeHtml(String(settings.cutoff_end).slice(0, 5)) + '" required></div>' +
    '<label class="checkbox-field"><input id="peak-season" name="peak_season_tor" type="checkbox"' + (peak ? ' checked' : '') + '> Peak-season TOR</label>' +
    '<button class="button button-primary" type="submit">Save settings</button></form><p class="panel-description">Current window: ' + escapeHtml(settings.cutoff_start) + '–' + escapeHtml(settings.cutoff_end) + ' Asia/Manila</p></div></section>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Staff RBAC directory</h2><p class="panel-description">Activate or deactivate access while keeping each account assigned to its existing role.</p></div><span class="role-pill">' + accounts.length + ' accounts</span></header>' +
    renderDirectory(accounts) + '</section>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">System audit log</h2><p class="panel-description">Search actions, records, and logged change details.</p></div></header><div class="table-toolbar"><label class="sr-only" for="audit-search">Search audit log</label><input id="audit-search" type="search" placeholder="Search actions, targets, details"><button id="audit-search-button" class="button button-secondary button-small" type="button">Search</button><button id="audit-refresh" class="button button-secondary button-small" type="button">Refresh</button></div><div id="audit-results">' + renderAudit(audit) + '</div></section>' +
    '<section class="panel"><header class="panel-header"><div><h2 class="panel-title">Reset CMDI data</h2><p class="panel-description">Restore staff accounts, settings, and the catalog. Requests, clearances, and audit history will be empty.</p></div><button id="reset-demo-data" class="button button-danger button-small" type="button">Reset CMDI Data</button></header></section>';

  if (!container.dataset.itBound) {
    container.dataset.itBound = 'true';
    container.addEventListener('submit', async (event) => {
      if (!event.target.matches('#settings-form')) return;
      event.preventDefault();
      const form = event.target;
      const start = form.elements.cutoff_start.value;
      const end = form.elements.cutoff_end.value;
      if (!start || !end || start >= end) {
        setNotice(container, 'The cut-off start must be earlier than the end.', 'error');
        return;
      }
      const button = form.querySelector('[type="submit"]');
      button.disabled = true;
      try {
        await apiRequest('/admin/settings', { method: 'PATCH', body: {
          cutoff_start: start + ':00', cutoff_end: end + ':00',
          peak_season_tor: form.elements.peak_season_tor.checked,
        } });
        setNotice(container, 'System settings saved and recorded in the audit log.', 'success');
        await load(container);
      } catch (error) {
        setNotice(container, error.message || 'Settings could not be saved.', 'error');
        button.disabled = false;
      }
    });
    container.addEventListener('click', async (event) => {
      const accountButton = event.target.closest('[data-account-id]');
      if (accountButton) {
        accountButton.disabled = true;
        try {
          await apiRequest('/admin/staff-directory/' + encodeURIComponent(accountButton.dataset.accountId) + '/status', {
            method: 'PATCH', body: { is_active: accountButton.dataset.accountActive !== 'true' },
          });
          setNotice(container, 'Account access status updated.', 'success');
          await load(container);
        } catch (error) {
          setNotice(container, error.message || 'Account status could not be updated.', 'error');
          accountButton.disabled = false;
        }
        return;
      }
      if (event.target.closest('#audit-search-button')) await loadAudit(container);
      if (event.target.closest('#audit-refresh')) await loadAudit(container);
      if (event.target.closest('#reset-demo-data')) {
        if (!window.confirm('Reset CMDI data? This removes registrations and changes, then restores staff accounts, settings, and the catalog with empty requests, clearances, and audit history.')) return;
        try {
          await apiRequest('/admin/reset-demo-data', { method: 'POST' });
          await load(container);
          setNotice(container, 'CMDI data reset. Requests, clearances, and audit history are empty.', 'success');
        } catch (error) {
          setNotice(container, error.message || 'CMDI data could not be reset.', 'error');
        }
      }
    });
    container.addEventListener('keydown', (event) => {
      if (event.target.matches('#audit-search') && event.key === 'Enter') {
        event.preventDefault();
        loadAudit(container);
      }
    });
  }
}

async function loadAudit(container) {
  const search = container.querySelector('#audit-search')?.value.trim() || '';
  const query = new URLSearchParams({ limit: '100' });
  if (search) query.set('search', search);
  const target = container.querySelector('#audit-results');
  target.innerHTML = '<div class="state">Loading audit entries…</div>';
  try {
    const data = await apiRequest('/admin/audit-log?' + query.toString());
    target.innerHTML = renderAudit(data.entries);
  } catch (error) {
    target.innerHTML = '<div class="state state-error" role="alert">' + escapeHtml(error.message || 'Audit log could not be loaded.') + '</div>';
  }
}

async function load(container) {
  try {
    const [workspace, directory, audit] = await Promise.all([
      apiRequest('/staff/workspace'),
      apiRequest('/admin/staff-directory'),
      apiRequest('/admin/audit-log?limit=100'),
    ]);
    if (workspace.role !== 'I.T.') throw new Error('System governance is restricted to the I.T. role.');
    render(container, workspace, directory.accounts || [], audit.entries || []);
  } catch (error) {
    container.innerHTML = '<div class="panel"><div class="state state-error" role="alert">' + escapeHtml(error.message || 'System governance workspace could not be loaded.') + '</div></div>';
  }
}

export function mount(container, workspace) {
  if (workspace.role !== 'I.T.') throw new Error('System governance role mismatch.');
  load(container);
}
