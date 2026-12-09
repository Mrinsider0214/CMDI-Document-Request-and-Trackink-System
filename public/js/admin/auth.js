import { apiRequest, getToken, getSessionUser, setSession, logout } from './api.js';

function stripLoginCredentialsFromUrl() {
  const url = new URL(window.location.href);
  const credentialParams = ['cmdi_login_email', 'cmdi_login_secret', 'email', 'password', 'login_email', 'login_secret'];
  let changed = false;
  for (const param of credentialParams) {
    if (!url.searchParams.has(param)) continue;
    url.searchParams.delete(param);
    changed = true;
  }
  if (changed) window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}

stripLoginCredentialsFromUrl();

const EMAIL_PATTERN = /^[A-Za-z0-9._%+-]+@cmdi\.edu\.ph$/i;
const PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{10,}$/;
const STAFF_ROLES = [
  'Guidance Counselor', 'Librarian', 'OSAS', 'Research',
  'Cashier / Finance', 'Program Head', 'Registrar', 'I.T.',
  'SUPER_ADMIN', 'IT_ADMIN',
];
const REGISTRABLE_STAFF_ROLES = STAFF_ROLES.filter((role) => !['SUPER_ADMIN', 'IT_ADMIN'].includes(role));

function message(id, text, kind = 'error') {
  const element = document.getElementById(id);
  element.textContent = text || '';
  element.dataset.kind = kind;
}

function setVisible(element, visible) {
  element.hidden = !visible;
  element.classList.toggle('hidden', !visible);
}

function clearLoginForm() {
  const form = document.getElementById('login-form');
  const email = document.getElementById('cmdi-login-email');
  const password = document.getElementById('cmdi-login-secret');
  const toggle = document.querySelector('[data-password-toggle="cmdi-login-secret"]');
  const clear = () => {
    form?.reset();
    for (const input of [email, password]) {
      if (!input) continue;
      input.value = '';
      input.defaultValue = '';
      input.setAttribute('readonly', '');
    }
    if (password) password.type = 'password';
    if (toggle) {
      toggle.textContent = 'Show';
      toggle.setAttribute('aria-pressed', 'false');
    }
    message('login-email-error', '');
  };
  clear();
  for (const delay of [0, 50, 150, 300]) window.setTimeout(clear, delay);
}

function bindLoginFieldUnlock(input) {
  if (!input) return;
  const unlock = (event) => {
    if (event.isTrusted) input.removeAttribute('readonly');
  };
  input.addEventListener('focus', unlock);
  input.addEventListener('pointerdown', unlock);
  input.addEventListener('keydown', unlock);
}

function bindEmail(inputId, errorId) {
  const input = document.getElementById(inputId);
  const error = document.getElementById(errorId);
  const validate = () => {
    const value = input.value.trim();
    const valid = EMAIL_PATTERN.test(value);
    input.setAttribute('aria-invalid', String(Boolean(value) && !valid));
    error.textContent = value && !valid ? 'Use a valid institutional email ending in @cmdi.edu.ph.' : '';
    return valid;
  };
  input.addEventListener('input', validate);
  input.addEventListener('blur', validate);
  return validate;
}

function switchAuth(view) {
  const registering = view === 'register';
  setVisible(document.getElementById('login-view'), !registering);
  setVisible(document.getElementById('register-view'), registering);
  if (registering) document.getElementById('register-name').focus();
  message('login-message', '');
  message('register-message', '');
}

function togglePassword(button) {
  const input = document.getElementById(button.dataset.passwordToggle);
  const showing = input.type === 'text';
  input.type = showing ? 'password' : 'text';
  button.textContent = showing ? 'Show' : 'Hide';
  button.setAttribute('aria-pressed', String(!showing));
}

function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}

function validRole(role) {
  return STAFF_ROLES.includes(role) || role === 'IT_ADMIN';
}

export function initAuth(onAuthenticated) {
  const authView = document.getElementById('auth-view');
  const appView = document.getElementById('admin-app');
  const loginEmailValid = bindEmail('cmdi-login-email', 'login-email-error');
  const registerEmailValid = bindEmail('register-email', 'register-email-error');
  bindLoginFieldUnlock(document.getElementById('cmdi-login-email'));
  bindLoginFieldUnlock(document.getElementById('cmdi-login-secret'));

  document.querySelectorAll('[data-auth-switch]').forEach((button) => button.addEventListener('click', () => switchAuth(button.dataset.authSwitch)));
  document.querySelectorAll('[data-password-toggle]').forEach((button) => {
    const input = document.getElementById(button.dataset.passwordToggle);
    if (input) input.type = 'password';
    button.textContent = 'Show';
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => togglePassword(button));
  });
  document.getElementById('sign-out').addEventListener('click', () => logout('signed-out'));
  window.addEventListener('cmdi:staff-logout', () => {
    setVisible(appView, false);
    setVisible(authView, true);
    switchAuth('login');
    message('login-message', 'Your session ended. Sign in again.', 'info');
    clearLoginForm();
    document.getElementById('workspace-content').replaceChildren();
  });

  document.getElementById('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!loginEmailValid() || !form.reportValidity()) return;
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    message('login-message', 'Signing in…', 'info');
    try {
      const data = await apiRequest('/auth/admin/login', { method: 'POST', body: { email: form.elements.cmdi_login_email.value, password: form.elements.cmdi_login_secret.value }, authenticated: false });
      if (data.user?.portalType !== 'staff' || !validRole(data.user?.role)) throw new Error('The returned account role is invalid.');
      setSession(data.token, data.user);
      setVisible(authView, false);
      setVisible(appView, true);
      onAuthenticated(data.user);
    } catch (error) {
      message('login-message', error.message || 'Sign in could not be completed.');
    } finally {
      button.disabled = false;
    }
  });

  document.getElementById('register-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const password = document.getElementById('register-password');
    const confirmation = document.getElementById('confirm-password');
    const role = document.getElementById('register-role').value;
    if (!registerEmailValid() || !form.reportValidity()) return;
    if (!REGISTRABLE_STAFF_ROLES.includes(role)) {
      message('register-message', 'Choose an available staff role.');
      return;
    }
    if (!PASSWORD_PATTERN.test(password.value)) {
      message('register-message', 'Use at least 10 characters with uppercase, lowercase, number, and symbol.');
      password.focus();
      return;
    }
    if (password.value !== confirmation.value) {
      message('register-message', 'Passwords do not match.');
      confirmation.focus();
      return;
    }
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    message('register-message', 'Creating your account…', 'info');
    try {
      const data = await apiRequest('/auth/admin/register', { method: 'POST', body: formData(form), authenticated: false });
      if (data.user?.portalType !== 'staff' || !validRole(data.user?.role)) throw new Error('The returned account role is invalid.');
      setSession(data.token, data.user);
      setVisible(authView, false);
      setVisible(appView, true);
      onAuthenticated(data.user);
    } catch (error) {
      message('register-message', error.message || 'Account creation could not be completed.');
    } finally {
      button.disabled = false;
    }
  });

  if (getToken()) {
    const user = getSessionUser();
    apiRequest('/staff/workspace').then((workspace) => {
      if (!validRole(workspace.role)) throw new Error('The assigned role is invalid.');
      setVisible(authView, false);
      setVisible(appView, true);
      onAuthenticated(user, workspace);
    }).catch((error) => {
      if (error.status !== 401) {
        setVisible(appView, false);
        setVisible(authView, true);
        switchAuth('login');
        message('login-message', error.message || 'Your saved session could not be verified.', 'info');
      }
    });
  } else {
    clearLoginForm();
    setVisible(appView, false);
    setVisible(authView, true);
    switchAuth('login');
  }
}
