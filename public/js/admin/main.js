import { initAuth } from './auth.js';
import { apiRequest, logout } from './api.js';

const WORKSPACES = {
  'Guidance Counselor': () => import('./workspaces/guidance.js'),
  Librarian: () => import('./workspaces/unitClearance.js'),
  OSAS: () => import('./workspaces/unitClearance.js'),
  Research: () => import('./workspaces/unitClearance.js'),
  'Cashier / Finance': () => import('./workspaces/cashier.js'),
  'Program Head': () => import('./workspaces/programHead.js'),
  Registrar: () => import('./workspaces/registrar.js'),
  'I.T.': () => import('./workspaces/it.js'),
};

const workspaceContent = () => document.getElementById('workspace-content');

async function enterWorkspace(user, initialWorkspace) {
  const app = document.getElementById('admin-app');
  app.classList.remove('hidden');
  const role = initialWorkspace?.role || user?.role;
  if (!Object.hasOwn(WORKSPACES, role) || (user?.role && user.role !== role)) {
    workspaceContent().innerHTML = '<div class="panel"><div class="state state-error" role="alert">The assigned account role could not be verified. Sign in again.</div></div>';
    logout('role-mismatch');
    return;
  }
  document.getElementById('active-role').textContent = role;
  document.getElementById('account-label').textContent = user?.fullName || user?.email || '';
  const host = document.createElement('div');
  host.id = 'role-workspace';
  host.className = 'workspace-grid';
  workspaceContent().replaceChildren(host);

  try {
    const workspace = initialWorkspace || await apiRequest('/staff/workspace');
    if (workspace.role !== role) throw new Error('The server workspace role does not match the account role.');
    const module = await WORKSPACES[role]();
    document.getElementById('workspace-title').textContent = module.title || role;
    document.getElementById('workspace-subtitle').textContent = module.subtitle || 'Assigned work queue.';
    module.mount(host, workspace);
  } catch (error) {
    if (error.status === 401) return;
    host.innerHTML = '<section class="panel"><div class="state state-error" role="alert">' +
      escapeHtml(error.message || 'Your assigned workspace could not be loaded.') +
      '<br><button class="button button-secondary button-small" type="button" data-retry-workspace>Try again</button></div></section>';
    host.addEventListener('click', (event) => {
      if (event.target.closest('[data-retry-workspace]')) enterWorkspace(user);
    }, { once: true });
  }
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

document.addEventListener('DOMContentLoaded', () => {
  window.addEventListener('cmdi:staff-session-error', (event) => {
    const formMessage = document.getElementById('login-message');
    formMessage.textContent = event.detail?.message || 'Your saved session could not be verified. Sign in again.';
    document.getElementById('auth-view').classList.remove('hidden');
  });
  window.addEventListener('cmdi:staff-logout', () => {
    document.getElementById('workspace-title').textContent = 'Workspace';
    document.getElementById('workspace-subtitle').textContent = 'Sign in to load an assigned work queue.';
  });
  initAuth(enterWorkspace);
});
