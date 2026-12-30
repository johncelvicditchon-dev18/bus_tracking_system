/* ==========================================================================
   Waypoint Maps — Login & Sign-up page logic
   Works with assets/js/backend.js: Firebase Authentication (email/password +
   Continue with Google) is the default, with the bundled Node server or the
   browser-local demo store as fallbacks.
   ========================================================================== */

(() => {
  'use strict';

  const Backend = window.WaypointBackend;
  const page = document.body.dataset.authPage; // 'login' | 'signup'
  const form = document.getElementById('auth-form');
  if (!form) return;

  const EMAIL_RE = /^[A-Za-z0-9._%+-]+@gmail\.com$/;
  const PASSWORD_RE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9\s]).{8,128}$/;
  const PASSWORD_MESSAGE = 'Password must contain at least 8 characters, including uppercase, lowercase, a number, and a special character.';
  // Bus drivers add their Bus Plate Number later in the driver dashboard;
  // sign-up only creates the driver account and role.

  const els = {
    submit: document.getElementById('auth-submit'),
    submitLabel: document.getElementById('auth-submit-label'),
    formError: document.getElementById('form-error'),
    formErrorText: document.getElementById('form-error-text'),
    modeNote: document.getElementById('auth-mode-note'),
    roleFieldset: document.getElementById('role-fieldset'),
    roleError: document.getElementById('role-error'),
    driverFields: document.getElementById('driver-fields'),
    adminFields: document.getElementById('admin-fields'),
    session: document.getElementById('auth-session'),
    sessionAvatar: document.getElementById('auth-session-avatar'),
    sessionName: document.getElementById('auth-session-name'),
    sessionDetail: document.getElementById('auth-session-detail'),
    sessionPrimary: document.getElementById('auth-session-primary'),
    sessionSignout: document.getElementById('auth-session-signout'),
    googleWrap: document.getElementById('google-auth'),
    googleBtn: document.getElementById('google-signin'),
    googleLabel: document.getElementById('google-signin-label'),
    googleHint: document.getElementById('google-signin-hint')
  };

  const fields = {};
  ['name', 'email', 'password'].forEach((name) => {
    const input = document.getElementById(name);
    if (!input) return;
    fields[name] = {
      input,
      error: document.getElementById(`${name}-error`),
      wrap: input.closest('.auth-field')
    };
  });

  const agencySelect = document.getElementById('agency-select');
  const agencyError = document.getElementById('agency-error');
  const agencyField = document.getElementById('agency-field');
  const agencyNote = document.getElementById('agency-note');
  let agenciesLoaded = false;
  let agenciesPromise = null;

  const roleInputs = Array.from(form.querySelectorAll('input[name="role"]'));
  const passwordRequirements = page === 'signup' && fields.password
    ? {
        input: fields.password.input,
        items: Array.from(document.querySelectorAll('#password-requirements [data-password-requirement]')),
        status: document.getElementById('password-requirements-status'),
        lastAnnouncement: ''
      }
    : null;
  const PASSWORD_CHECKS = {
    length: (value) => value.length >= 8 && value.length <= 128,
    uppercase: (value) => /[A-Z]/.test(value),
    lowercase: (value) => /[a-z]/.test(value),
    number: (value) => /\d/.test(value),
    special: (value) => /[^A-Za-z0-9\s]/.test(value)
  };
  let busy = false;
  let googleBusy = false;

  /* ------------------------------------------------------------------------
     Small helpers
     ------------------------------------------------------------------------ */

  function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
  }

  function normalizeName(value) {
    return String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();
  }

  function forceUppercaseInput(input) {
    if (!input || input.value === input.value.toUpperCase()) return;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    input.value = input.value.toUpperCase();
    if (typeof start === 'number' && typeof end === 'number') {
      try {
        input.setSelectionRange(start, end);
      } catch (error) {
        // Some input types do not support selection ranges.
      }
    }
  }

  function initialsOf(name, email) {
    const source = String(name || email || 'Waypoint').trim();
    const parts = source.split(/[\s._-]+/).filter(Boolean);
    const letters = parts.slice(0, 2).map((part) => part[0]).join('');
    return (letters || 'W').toUpperCase();
  }

  function roleLabel(role) {
    if (role === 'driver') return 'Bus driver';
    if (role === 'admin') return 'Administrator';
    return 'Passenger';
  }

  function selectedRole() {
    const checked = roleInputs.find((input) => input.checked);
    return checked ? checked.value : '';
  }

  function setFieldError(name, message) {
    const field = fields[name];
    if (!field) return;
    const hasError = Boolean(message);
    field.error.textContent = message || '';
    field.error.hidden = !hasError;
    field.wrap.classList.toggle('has-error', hasError);
    field.input.setAttribute('aria-invalid', hasError ? 'true' : 'false');
  }

  function clearFieldError(name) {
    if (fields[name]) setFieldError(name, '');
  }

  function setRoleError(message) {
    const hasError = Boolean(message);
    els.roleError.textContent = message || '';
    els.roleError.hidden = !hasError;
    if (els.roleFieldset) els.roleFieldset.classList.toggle('has-error', hasError);
  }

  function setAgencyError(message) {
    const hasError = Boolean(message);
    if (agencyError) {
      agencyError.textContent = message || '';
      agencyError.hidden = !hasError;
    }
    if (agencyField) agencyField.classList.toggle('has-error', hasError);
    if (agencySelect) agencySelect.setAttribute('aria-invalid', hasError ? 'true' : 'false');
  }

  function selectedAgencyId() {
    return agencySelect ? (agencySelect.value || 'new') : 'new';
  }

  function selectedAgencyName() {
    if (!agencySelect || agencySelect.value === 'new') return '';
    const option = agencySelect.options[agencySelect.selectedIndex];
    return option ? option.textContent : '';
  }

  function setAgencyNote(parts) {
    const span = agencyNote ? agencyNote.querySelector('span') : null;
    if (!span) return;
    span.textContent = '';
    parts.forEach((part) => {
      if (typeof part === 'string') {
        span.appendChild(document.createTextNode(part));
      } else {
        const strong = document.createElement('strong');
        strong.textContent = part.strong;
        span.appendChild(strong);
      }
    });
  }

  function updateAgencyNote() {
    if (selectedRole() !== 'admin') return;
    const name = selectedAgencyName();
    if (name) {
      setAgencyNote(['You will join ', { strong: name }, ' as an administrator and manage its drivers from the dashboard.']);
    } else {
      setAgencyNote([
        'Choose an existing agency to join it, or keep ',
        { strong: 'NEW AGENCY' },
        ' to set up your own agency name and logo in the dashboard.'
      ]);
    }
  }

  function populateAgencies(list) {
    if (!agencySelect) return;
    const current = selectedAgencyId();
    agencySelect.textContent = '';
    const newOption = document.createElement('option');
    newOption.value = 'new';
    newOption.textContent = 'NEW AGENCY';
    agencySelect.appendChild(newOption);
    list.forEach((agency) => {
      if (!agency || !agency.id || !agency.agencyName) return;
      const option = document.createElement('option');
      option.value = String(agency.id);
      option.textContent = agency.agencyName;
      agencySelect.appendChild(option);
    });
    const hasCurrent = Array.from(agencySelect.options).some((option) => option.value === current);
    agencySelect.value = hasCurrent ? current : 'new';
  }

  function loadAgencies(force) {
    if (!agencySelect || !Backend || typeof Backend.getAgencies !== 'function') return Promise.resolve();
    if (agenciesLoaded && !force) return Promise.resolve();
    if (agenciesPromise && !force) return agenciesPromise;
    agencySelect.setAttribute('aria-busy', 'true');
    agenciesPromise = (async () => {
      try {
        const list = await Backend.getAgencies();
        populateAgencies(Array.isArray(list) ? list : []);
        agenciesLoaded = true;
      } catch (error) {
        agenciesLoaded = false;
      } finally {
        agencySelect.removeAttribute('aria-busy');
        agenciesPromise = null;
      }
      updateAgencyNote();
      updateGoogleUi();
    })();
    return agenciesPromise;
  }

  function showFormError(message) {
    els.formErrorText.textContent = message;
    els.formError.hidden = false;
  }

  function hideFormError() {
    els.formError.hidden = true;
    els.formErrorText.textContent = '';
  }

  function setLoading(loading, label) {
    els.submit.disabled = loading;
    els.submit.classList.toggle('is-loading', loading);
    els.submit.setAttribute('aria-busy', loading ? 'true' : 'false');
    if (label) els.submitLabel.textContent = label;
    if (els.googleBtn) els.googleBtn.disabled = loading;
  }

  function setGoogleLoading(loading) {
    googleBusy = loading;
    if (!els.googleBtn) return;
    els.googleBtn.classList.toggle('is-loading', loading);
    els.googleBtn.setAttribute('aria-busy', loading ? 'true' : 'false');
    if (els.googleLabel) els.googleLabel.textContent = loading ? 'Connecting to Google…' : 'Continue with Google';
    updateGoogleUi();
  }

  function googleBlockAllowed() {
    if (!Backend || typeof Backend.signInWithGoogle !== 'function') return false;
    return Backend.getMode() === 'firebase';
  }

  // On sign-up, Google is available for all roles but only after the person
  // picks Passenger, Bus driver, or Administrator. Bus drivers add their Bus
  // Plate Number later in the driver dashboard; administrators set up their
  // transportation agency in the administrator dashboard.
  function updateGoogleUi() {
    if (!els.googleWrap) return;
    const available = googleBlockAllowed();
    els.googleWrap.hidden = !available;
    if (!available) return;

    const role = page === 'signup' ? selectedRole() : 'passenger';
    const waitingForRole = page === 'signup' && !role;
    const isDriver = page === 'signup' && role === 'driver';
    const isAdmin = page === 'signup' && role === 'admin';
    const blocked = waitingForRole;

    els.googleWrap.dataset.role = role || 'unselected';

    if (els.googleBtn) {
      els.googleBtn.classList.toggle('is-blocked', blocked);
      els.googleBtn.setAttribute('aria-disabled', blocked || googleBusy ? 'true' : 'false');
      els.googleBtn.disabled = googleBusy;
    }

    if (els.googleLabel && !googleBusy) {
      els.googleLabel.textContent = 'Continue with Google';
    }

    if (page === 'signup' && els.googleHint) {
      if (waitingForRole) {
        els.googleHint.textContent = 'Choose Passenger, Bus driver, or Administrator above to continue with Google.';
      } else if (isDriver) {
        els.googleHint.textContent = 'Google will create a Bus driver account. Add your Bus Plate Number in the driver dashboard before switching ON TRAVEL.';
      } else if (isAdmin) {
        const chosen = selectedAgencyName();
        els.googleHint.textContent = chosen
          ? `Google will create an Administrator account for ${chosen}.`
          : 'Google will create an Administrator account. Set up your new transportation agency in the dashboard.';
      } else {
        els.googleHint.textContent = 'Google will create a Passenger account using your Google name and Gmail address.';
      }
    }
  }

  // Cache only the administrator marker so index.html can skip loading the map
  // entirely when an administrator navigates back to it.
  function rememberRoleHint(user) {
    try {
      if (user && user.role === 'admin') window.localStorage.setItem('waypoint.role.v1', 'admin');
      else if (window.localStorage.getItem('waypoint.role.v1') === 'admin') window.localStorage.removeItem('waypoint.role.v1');
    } catch (error) {
      // Storage can be unavailable in locked-down browsers.
    }
  }

  function redirectToDashboard(user) {
    rememberRoleHint(user);
    const destination = user && user.role === 'admin' ? '../pages/admin.html?welcome=1' : '../index.html?welcome=1';
    window.location.href = destination;
  }

  function updatePasswordRequirements({ announce = false } = {}) {
    if (!passwordRequirements || !passwordRequirements.items.length) return;
    const value = passwordRequirements.input.value;
    let metCount = 0;

    passwordRequirements.items.forEach((item) => {
      const key = item.getAttribute('data-password-requirement');
      const check = PASSWORD_CHECKS[key];
      const met = Boolean(check && check(value));
      if (met) metCount += 1;
      item.classList.toggle('is-met', met);
      const status = item.querySelector('[data-requirement-status]');
      if (status) status.textContent = met ? 'Met' : 'Not met';
    });

    if (!announce || !passwordRequirements.status) return;
    const total = passwordRequirements.items.length;
    const message = metCount === total
      ? 'All password requirements met.'
      : `${metCount} of ${total} password requirements met.`;
    if (message !== passwordRequirements.lastAnnouncement) {
      passwordRequirements.lastAnnouncement = message;
      passwordRequirements.status.textContent = message;
    }
  }

  /* ------------------------------------------------------------------------
     Password visibility + live error clearing
     ------------------------------------------------------------------------ */

  document.querySelectorAll('[data-password-toggle]').forEach((button) => {
    const input = document.getElementById(button.getAttribute('data-password-toggle'));
    if (!input) return;
    const use = button.querySelector('use');
    const update = () => {
      const visible = input.type === 'text';
      button.setAttribute('aria-pressed', visible ? 'true' : 'false');
      button.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
      button.title = visible ? 'Hide password' : 'Show password';
      if (use) use.setAttribute('href', visible ? '#i-eye-off' : '#i-eye');
    };
    button.addEventListener('click', () => {
      input.type = input.type === 'password' ? 'text' : 'password';
      update();
      input.focus({ preventScroll: true });
    });
    update();
  });

  Object.keys(fields).forEach((name) => {
    fields[name].input.addEventListener('input', () => {
      if (name === 'name') forceUppercaseInput(fields.name.input);
      clearFieldError(name);
      hideFormError();
    });
  });

  if (passwordRequirements) {
    const syncPasswordRequirements = () => updatePasswordRequirements({ announce: true });
    passwordRequirements.input.addEventListener('input', syncPasswordRequirements);
    passwordRequirements.input.addEventListener('change', syncPasswordRequirements);
    updatePasswordRequirements();
  }

  if (agencySelect) {
    agencySelect.addEventListener('change', () => {
      setAgencyError('');
      hideFormError();
      updateAgencyNote();
      updateGoogleUi();
    });
  }

  roleInputs.forEach((input) => {
    input.addEventListener('change', () => {
      setRoleError('');
      setAgencyError('');
      hideFormError();
      const role = selectedRole();
      if (els.driverFields) els.driverFields.hidden = role !== 'driver';
      if (els.adminFields) els.adminFields.hidden = role !== 'admin';
      if (role === 'admin' && page === 'signup') loadAgencies();
      // Google sign-up follows the chosen role; drivers set their plate later
      // in the driver dashboard and administrators set up or join an agency.
      updateAgencyNote();
      updateGoogleUi();
    });
  });

  /* ------------------------------------------------------------------------
     Validation
     ------------------------------------------------------------------------ */

  function validateLogin(values) {
    let firstInvalid = null;
    if (!values.email) {
      setFieldError('email', 'Enter your Gmail address.');
      firstInvalid = firstInvalid || 'email';
    } else if (!EMAIL_RE.test(values.email)) {
      setFieldError('email', 'Enter a valid Gmail address ending in @gmail.com.');
      firstInvalid = firstInvalid || 'email';
    }
    if (!values.password) {
      setFieldError('password', 'Enter your password.');
      firstInvalid = firstInvalid || 'password';
    }
    if (firstInvalid) fields[firstInvalid].input.focus({ preventScroll: true });
    return !firstInvalid;
  }

  function validateSignup(values) {
    updatePasswordRequirements();
    let firstInvalid = null;
    const fail = (name, message) => {
      setFieldError(name, message);
      firstInvalid = firstInvalid || name;
    };

    if (!values.name) fail('name', 'Enter your full name.');
    else if (values.name.length < 2 || values.name.length > 60) fail('name', 'Your name must be 2–60 characters long.');

    if (!values.email) fail('email', 'Enter your Gmail address.');
    else if (!EMAIL_RE.test(values.email)) fail('email', 'Enter a valid Gmail address ending in @gmail.com.');

    if (!values.password) fail('password', 'Create a password.');
    else if (!PASSWORD_RE.test(values.password)) {
      fail('password', PASSWORD_MESSAGE);
    }

    if (!values.role) {
      setRoleError('Choose whether you are signing up as a passenger, a bus driver, or an administrator.');
      firstInvalid = firstInvalid || 'role';
    }

    if (page === 'signup' && values.role === 'admin' && !values.agencyId) {
      setAgencyError('Choose an agency or NEW AGENCY.');
      firstInvalid = firstInvalid || 'agency';
    }

    if (firstInvalid === 'role') {
      const firstRole = roleInputs[0];
      if (firstRole) firstRole.focus({ preventScroll: true });
    } else if (firstInvalid === 'agency') {
      if (agencySelect) agencySelect.focus({ preventScroll: true });
    } else if (firstInvalid) {
      fields[firstInvalid].input.focus({ preventScroll: true });
    }
    return !firstInvalid;
  }

  function collectValues() {
    const values = {
      email: normalizeEmail(fields.email.input.value),
      password: fields.password.input.value,
      role: selectedRole()
    };
    if (fields.name) values.name = normalizeName(fields.name.input.value);
    if (page === 'signup' && values.role === 'admin') values.agencyId = selectedAgencyId();
    return values;
  }

  /* ------------------------------------------------------------------------
     Submit
     ------------------------------------------------------------------------ */

  function applyServerError(error, values) {
    const code = error && error.code;
    const message = (error && error.message) || 'Something went wrong. Please try again.';

    if (code === 'EMAIL_TAKEN') {
      setFieldError('email', 'An account with this Gmail address already exists. Try signing in instead.');
      fields.email.input.focus({ preventScroll: true });
      return;
    }
    if (code === 'INVALID_EMAIL') {
      setFieldError('email', message);
      fields.email.input.focus({ preventScroll: true });
      return;
    }
    if (code === 'INVALID_NAME' && fields.name) {
      setFieldError('name', message);
      fields.name.input.focus({ preventScroll: true });
      return;
    }
    if (code === 'INVALID_ROLE') {
      setRoleError(message);
      return;
    }
    if (code === 'AGENCY_NOT_FOUND' && values && values.role === 'admin') {
      setAgencyError(message);
      if (agencySelect) agencySelect.focus({ preventScroll: true });
      loadAgencies(true);
      return;
    }
    if (code === 'INVALID_PASSWORD' && page === 'signup') {
      setFieldError('password', message);
      fields.password.input.focus({ preventScroll: true });
      return;
    }
    if (code === 'INVALID_CREDENTIALS') {
      showFormError(message);
      fields.password.input.focus({ preventScroll: true });
      fields.password.input.select();
      if (values) fields.password.input.value = '';
      return;
    }
    showFormError(message);
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;

    hideFormError();
    const values = collectValues();
    const valid = page === 'login' ? validateLogin(values) : validateSignup(values);
    if (!valid) return;

    if (!Backend) {
      showFormError('The account service could not be loaded. Reload the page and try again.');
      return;
    }

    busy = true;
    setLoading(true, page === 'login' ? 'Signing in…' : 'Creating account…');

    try {
      await Backend.init();
      let user;
      if (page === 'login') {
        user = await Backend.login({ email: values.email, password: values.password });
      } else {
        const payload = {
          name: values.name,
          email: values.email,
          password: values.password,
          role: values.role
        };
        if (values.role === 'admin') payload.agencyId = values.agencyId;
        user = await Backend.signup(payload);
      }
      redirectToDashboard(user);
    } catch (error) {
      applyServerError(error, values);
      busy = false;
      setLoading(false, page === 'login' ? 'Sign in' : 'Create account');
    }
  });

  /* ------------------------------------------------------------------------
     Continue with Google (Firebase Authentication; role-aware on sign-up)
     ------------------------------------------------------------------------ */

  function focusRoleSelection() {
    if (els.roleFieldset && typeof els.roleFieldset.scrollIntoView === 'function') {
      els.roleFieldset.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (roleInputs[0]) roleInputs[0].focus({ preventScroll: true });
  }

  if (els.googleBtn) {
    els.googleBtn.addEventListener('click', async () => {
      if (busy) return;
      if (!Backend || typeof Backend.signInWithGoogle !== 'function') {
        showFormError('Google sign-in is not available right now. Reload the page and try again.');
        return;
      }

      // Google account creation on signup.html always requires an explicit
      // Passenger, Bus driver, or Administrator role choice before opening
      // Google's chooser.
      let googlePayload;
      if (page === 'signup') {
        const role = selectedRole();
        if (!role) {
          setRoleError('Choose Passenger, Bus driver, or Administrator before continuing with Google.');
          focusRoleSelection();
          return;
        }
        googlePayload = { role };
        if (role === 'admin') googlePayload.agencyId = selectedAgencyId();
      }

      hideFormError();
      busy = true;
      els.submit.disabled = true;
      setGoogleLoading(true);
      try {
        await Backend.init();
        const googleUser = await Backend.signInWithGoogle(googlePayload);
        redirectToDashboard(googleUser);
      } catch (error) {
        const code = error && error.code;
        if (code === 'POPUP_CLOSED') {
          // The person closed the Google account chooser; no error banner needed.
        } else if (page === 'signup') {
          applyServerError(error, collectValues());
        } else if (code === 'INVALID_EMAIL' && fields.email) {
          setFieldError('email', (error && error.message) || 'Use a Gmail address to continue with Google.');
          fields.email.input.focus({ preventScroll: true });
        } else {
          showFormError((error && error.message) || 'Google sign-in could not be completed. Please try again.');
        }
        busy = false;
        els.submit.disabled = false;
        setGoogleLoading(false);
      }
    });
  }

  /* ------------------------------------------------------------------------
     Existing session banner + backend mode note
     ------------------------------------------------------------------------ */

  async function refreshSessionBanner() {
    if (!els.session || !Backend) return;
    let user = null;
    try {
      user = await Backend.me();
    } catch (error) {
      user = null;
    }
    rememberRoleHint(user);
    if (!user) {
      els.session.hidden = true;
      return;
    }
    els.session.hidden = false;
    els.sessionAvatar.textContent = initialsOf(user.name, user.email);
    els.sessionName.textContent = user.name || user.email;
    const extra = user.role === 'driver' && user.busPlateNumber
      ? ` · Bus ${user.busPlateNumber}`
      : (user.role === 'admin' && user.agencyName ? ` · ${user.agencyName}` : '');
    els.sessionDetail.textContent = `${user.email} · ${roleLabel(user.role)}${extra}`;
    if (els.sessionPrimary) {
      const isAdmin = user.role === 'admin';
      els.sessionPrimary.textContent = isAdmin ? 'Open dashboard' : 'Open map';
      els.sessionPrimary.href = isAdmin ? '../pages/admin.html' : '../index.html';
    }
  }

  if (els.sessionSignout) {
    els.sessionSignout.addEventListener('click', async () => {
      if (!Backend) return;
      els.sessionSignout.disabled = true;
      try {
        await Backend.logout();
      } catch (error) {
        // The local session is still cleared below when the server is unreachable.
      }
      els.sessionSignout.disabled = false;
      await refreshSessionBanner();
    });
  }

  async function boot() {
    if (!Backend) {
      showFormError('The account service could not be loaded. Reload the page and try again.');
      return;
    }
    try {
      await Backend.init();
    } catch (error) {
      // Fall through: mode note stays hidden and requests will surface an error on submit.
    }
    if (Backend.getMode() === 'local' && els.modeNote) els.modeNote.hidden = false;
    updateAgencyNote();
    updateGoogleUi();
    if (page === 'signup') await loadAgencies();
    await refreshSessionBanner();
  }

  boot();
})();
