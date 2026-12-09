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

const strandsByLevel = {
  SHS: [
    ['TVL-ICT', 'TVL – ICT (Information and Communications Technology)'],
    ['TVL-HE-COOKERY', 'TVL – HE – Cookery (Home Economics – Cookery)'],
    ['TVL-HE-TOURISM', 'TVL – HE – Tourism (Home Economics – Tourism)'],
    ['ABM', 'ABM (Accountancy, Business, and Management)'],
    ['HUMSS', 'HUMSS (Humanities and Social Sciences)'],
    ['STEM', 'STEM (Science, Technology, Engineering, and Mathematics — for CMDI San Pablo Campus Only)'],
  ],
  COLLEGE: [
    ['BSIS', 'Bachelor of Science in Information Systems (BSIS)'],
    ['BSE', 'Bachelor of Science in Entrepreneurship (BSE)'],
    ['BSA', 'Bachelor of Science in Accountancy (BSA)'],
    ['BST', 'Bachelor of Science in Tourism (BST)'],
    ['BSCrim', 'Bachelor of Science in Criminology (BSCrim)'],
    ['BSAIS', 'Bachelor of Science in Accounting Information System (BSAIS)'],
  ],
};

function setMessage(id, message, kind = 'error') {
  const element = document.getElementById(id);
  if (!element) return;
  element.textContent = message || '';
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
    setMessage('login-email-error', '');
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

function validateEmail(input, errorNode) {
  const value = input.value.trim();
  const valid = EMAIL_PATTERN.test(value);
  input.setAttribute('aria-invalid', String(value.length > 0 && !valid));
  errorNode.textContent = value && !valid ? 'Use a valid institutional email ending in @cmdi.edu.ph.' : '';
  return valid;
}

function configureEmailValidation(inputId, errorId) {
  const input = document.getElementById(inputId);
  const error = document.getElementById(errorId);
  if (!input || !error) return () => false;
  input.addEventListener('input', () => validateEmail(input, error));
  input.addEventListener('blur', () => validateEmail(input, error));
  return () => validateEmail(input, error);
}

function switchView(view) {
  const login = document.getElementById('login-view');
  const registration = document.getElementById('register-view');
  const isRegister = view === 'register';
  setVisible(login, !isRegister);
  setVisible(registration, isRegister);
  if (isRegister) document.getElementById('register-name').focus();
  setMessage('login-message', '');
  setMessage('register-message', '');
}

function updateProgramOptions() {
  const level = document.getElementById('program-level');
  const course = document.getElementById('strand-course');
  const label = document.getElementById('strand-label');
  const choices = strandsByLevel[level.value] || [];
  course.replaceChildren(new Option(choices.length ? 'Choose a strand or course' : 'Choose a program level first', ''));
  for (const [value, title] of choices) course.add(new Option(title, value));
  course.disabled = choices.length === 0;
  label.textContent = level.value === 'SHS' ? 'Strand' : level.value === 'COLLEGE' ? 'Course' : 'Strand / Course';
}

function togglePassword(button) {
  const inputId = button?.dataset?.passwordToggle;
  const input = inputId ? document.getElementById(inputId) : null;
  if (!input) return;
  const showing = input.type === 'text';
  input.type = showing ? 'password' : 'text';
  button.textContent = showing ? 'Show' : 'Hide';
  button.setAttribute('aria-pressed', String(!showing));
}

function formObject(form) {
  return Object.fromEntries(new FormData(form).entries());
}

function showAuthenticated(appView, authView, user, callback, dashboard) {
  window.dispatchEvent(new CustomEvent('cmdi:student-account-hydrating', { detail: { user } }));
  setVisible(authView, false);
  setVisible(appView, true);
  const greeting = document.getElementById('user-greeting');
  if (greeting && user?.fullName) greeting.textContent = user.fullName;
  callback?.(user, dashboard);
}

export function initAuth(onAuthenticated) {
  const authView = document.getElementById('auth-view');
  const appView = document.getElementById('app-view');
  const emailValidators = {
    login: configureEmailValidation('cmdi-login-email', 'login-email-error'),
    register: configureEmailValidation('register-email', 'register-email-error'),
  };
  bindLoginFieldUnlock(document.getElementById('cmdi-login-email'));
  bindLoginFieldUnlock(document.getElementById('cmdi-login-secret'));

  // Delegate auth controls so replacing or re-rendering form markup does not
  // leave newly created buttons and forms without handlers.
  authView.addEventListener('click', (event) => {
    const toggle = event.target.closest('[data-password-toggle]');
    if (toggle && authView.contains(toggle)) {
      event.preventDefault();
      togglePassword(toggle);
      return;
    }
    const switchButton = event.target.closest('[data-auth-switch]');
    if (switchButton && authView.contains(switchButton)) switchView(switchButton.dataset.authSwitch);
  });
  authView.querySelectorAll('[data-password-toggle]').forEach((button) => {
    const input = document.getElementById(button.dataset.passwordToggle);
    if (input) input.type = 'password';
    button.textContent = 'Show';
    button.setAttribute('aria-pressed', 'false');
  });
  document.getElementById('program-level')?.addEventListener('change', updateProgramOptions);

  authView.addEventListener('submit', async (event) => {
    if (event.target.id !== 'login-form' && event.target.id !== 'register-form') return;
    event.preventDefault();
    const isLogin = event.target.id === 'login-form';
    if (!isLogin) return handleRegistrationSubmit(event.target);
    const loginForm = event.target;
    const email = loginForm.querySelector('#cmdi-login-email');
    const password = loginForm.querySelector('#cmdi-login-secret');
    if (!email || !password) {
      setMessage('login-message', 'The sign-in form could not be loaded. Please refresh and try again.');
      return;
    }
    const credentials = { email: email.value.trim(), password: password.value };
    email.value = credentials.email;
    if (!emailValidators.login() || !loginForm.reportValidity()) return;
    const submit = loginForm.querySelector('[type="submit"]');
    if (submit) submit.disabled = true;
    setMessage('login-message', 'Signing in…', 'info');
    try {
      const data = await apiRequest('/auth/student/login', { method: 'POST', body: credentials, authenticated: false });
      if (!data?.token || !data?.user) throw new Error('Sign in could not be completed. Please try again.');
      setSession(data.token, data.user);
      setMessage('login-message', '');
      showAuthenticated(appView, authView, data.user, onAuthenticated);
    } catch (error) {
      setMessage('login-message', error?.message || 'Sign in could not be completed. Please try again.');
    } finally {
      if (submit) submit.disabled = false;
    }
  });

  async function handleRegistrationSubmit(form) {
    const emailValid = emailValidators.register();
    const password = document.getElementById('register-password');
    const confirmation = document.getElementById('confirm-password');
    if (!emailValid || !form.reportValidity()) return;
    if (!PASSWORD_PATTERN.test(password.value)) {
      setMessage('register-message', 'Use at least 10 characters with an uppercase letter, lowercase letter, number, and symbol.');
      password.focus();
      return;
    }
    if (password.value !== confirmation.value) {
      setMessage('register-message', 'Passwords do not match.');
      confirmation.focus();
      return;
    }
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    setMessage('register-message', 'Creating your account…', 'info');
    try {
      const data = await apiRequest('/auth/student/register', { method: 'POST', body: formObject(form), authenticated: false });
      setSession(data.token, data.user);
      setMessage('register-message', '');
      showAuthenticated(appView, authView, data.user, onAuthenticated);
    } catch (error) {
      setMessage('register-message', error.message || 'Account creation could not be completed.');
    } finally {
      submit.disabled = false;
    }
  }

  document.getElementById('sign-out').addEventListener('click', () => logout('signed-out'));

  window.addEventListener('cmdi:student-logout', () => {
    setVisible(appView, false);
    setVisible(authView, true);
    switchView('login');
    setMessage('login-message', 'Your session ended. Sign in again.', 'info');
    clearLoginForm();
  });

  if (getToken()) {
    const user = getSessionUser();
    apiRequest('/student/dashboard').then((dashboard) => {
      showAuthenticated(appView, authView, user, onAuthenticated, dashboard);
    }).catch((error) => {
      if (error.status !== 401) {
        setVisible(appView, false);
        setVisible(authView, true);
        switchView('login');
        setMessage('login-message', error.message || 'Your saved session could not be verified.', 'error');
      }
    });
  } else {
    clearLoginForm();
    setVisible(appView, false);
    setVisible(authView, true);
    switchView('login');
  }
}
