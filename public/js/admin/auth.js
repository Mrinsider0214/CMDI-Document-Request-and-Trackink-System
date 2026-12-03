import { apiRequest, getToken, getSessionUser, setSession, logout } from './api.js';

const EMAIL_PATTERN = /^[A-Za-z0-9._%+-]+@cmdi\.edu\.ph$/i;
const PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{10,}$/;
const STAFF_ROLES = [
  'Guidance Counselor', 'Librarian', 'OSAS', 'Research',
  'Cashier / Finance', 'Program Head', 'Registrar', 'I.T.',
];

function message(id, text, kind = 'error') {
  const element = document.getElementById(id);
  element.textContent = text || '';
  element.dataset.kind = kind;
}

function setVisible(element, visible) {
  element.hidden = !visible;
  element.classList.toggle('hidden', !visible);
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
  document.getElementById(registering ? 'register-name' : 'login-email').focus();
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
  return STAFF_ROLES.includes(role);
}

export function initAuth(onAuthenticated) {
  const authView = document.getElementById('auth-view');
  const appView = document.getElementById('admin-app');
  const loginEmailValid = bindEmail('login-email', 'login-email-error');
  const registerEmailValid = bindEmail('register-email', 'register-email-error');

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
      const data = await apiRequest('/auth/admin/login', { method: 'POST', body: formData(form), authenticated: false });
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
    if (!validRole(role)) {
      message('register-message', 'Choose one of the eight permitted staff roles.');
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
    setVisible(appView, false);
    setVisible(authView, true);
    switchAuth('login');
  }
}
