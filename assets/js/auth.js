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
  const PASSWORD_RE = /^(?=.*[A-Za-z])(?=.*\d).{8,128}$/;
  const PLATE_RE = /^[A-Z0-9][A-Z0-9 -]{2,13}[A-Z0-9]$/;

  const els = {
    submit: document.getElementById('auth-submit'),
    submitLabel: document.getElementById('auth-submit-label'),
    formError: document.getElementById('form-error'),
    formErrorText: document.getElementById('form-error-text'),
    modeNote: document.getElementById('auth-mode-note'),
    roleFieldset: document.getElementById('role-fieldset'),
    roleError: document.getElementById('role-error'),
    driverFields: document.getElementById('driver-fields'),
    session: document.getElementById('auth-session'),
    sessionAvatar: document.getElementById('auth-session-avatar'),
    sessionName: document.getElementById('auth-session-name'),
    sessionDetail: document.getElementById('auth-session-detail'),
    sessionSignout: document.getElementById('auth-session-signout'),
    googleWrap: document.getElementById('google-auth'),
    googleBtn: document.getElementById('google-signin'),
    googleLabel: document.getElementById('google-signin-label'),
    googleHint: document.getElementById('google-signin-hint')
  };

  const fields = {};
  ['name', 'email', 'password', 'plate'].forEach((name) => {
    const input = document.getElementById(name);
    if (!input) return;
    fields[name] = {
      input,
      error: document.getElementById(`${name}-error`),
      wrap: input.closest('.auth-field')
    };
  });

  const roleInputs = Array.from(form.querySelectorAll('input[name="role"]'));
  let busy = false;
  let googleBusy = false;
  let initialising = true;

  /* ------------------------------------------------------------------------
     Small helpers
     ------------------------------------------------------------------------ */

  function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
  }

  function normalizePlate(value) {
    return String(value || '').trim().toUpperCase().replace(/\s+/g, ' ');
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
    return role === 'driver' ? 'Bus driver' : 'Passenger';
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

  function googlePlateValue() {
    return fields.plate ? normalizePlate(fields.plate.input.value) : '';
  }

  // On sign-up, Google is available for both roles but only after the person
  // picks Passenger or Bus driver (and enters a Bus Plate Number for drivers).
  function updateGoogleUi() {
    if (!els.googleWrap) return;
    const available = googleBlockAllowed();
    els.googleWrap.hidden = !available;
    if (!available) return;

    const role = page === 'signup' ? selectedRole() : 'passenger';
    const waitingForRole = page === 'signup' && !role;
    const isDriver = page === 'signup' && role === 'driver';
    const plate = isDriver ? googlePlateValue() : '';
    const waitingForPlate = isDriver && !plate;
    const blocked = waitingForRole || waitingForPlate;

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
        els.googleHint.textContent = 'Choose Passenger or Bus driver above to continue with Google.';
      } else if (waitingForPlate) {
        els.googleHint.textContent = 'Enter your Bus Plate Number above, then continue with Google to create your Bus driver account.';
      } else if (isDriver) {
        els.googleHint.textContent = `Google will create a Bus driver account and link Bus Plate Number ${plate}.`;
      } else {
        els.googleHint.textContent = 'Google will create a Passenger account using your Google name and Gmail address.';
      }
    }
  }

  function redirectToMap() {
    window.location.href = 'index.html?welcome=1';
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
      if (name === 'plate') updateGoogleUi();
    });
  });

  roleInputs.forEach((input) => {
    input.addEventListener('change', () => {
      setRoleError('');
      hideFormError();
      const isDriver = selectedRole() === 'driver';
      if (els.driverFields) {
        const wasHidden = els.driverFields.hidden;
        els.driverFields.hidden = !isDriver;
        if (isDriver) {
          fields.plate.input.required = true;
          if (wasHidden && !initialising) fields.plate.input.focus({ preventScroll: true });
        } else {
          fields.plate.input.required = false;
          clearFieldError('plate');
        }
      }
      // Google sign-up follows the chosen role (and driver plate number).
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
      fail('password', 'Password must be at least 8 characters and include a letter and a number.');
    }

    if (!values.role) {
      setRoleError('Choose whether you are signing up as a passenger or a bus driver.');
      firstInvalid = firstInvalid || 'role';
    }

    if (values.role === 'driver') {
      if (!values.plate) fail('plate', 'Enter your Bus Plate ID Number.');
      else if (!PLATE_RE.test(values.plate) || (values.plate.match(/[A-Z0-9]/g) || []).length < 3) {
        fail('plate', 'Enter a valid Bus Plate ID Number (4–15 characters: letters, numbers, spaces or hyphens).');
      }
    }

    if (firstInvalid === 'role') {
      const firstRole = roleInputs[0];
      if (firstRole) firstRole.focus({ preventScroll: true });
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
    if (fields.plate) values.plate = normalizePlate(fields.plate.input.value);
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
    if (code === 'INVALID_PLATE' || code === 'PLATE_TAKEN') {
      if (fields.plate) {
        setFieldError('plate', message);
        fields.plate.input.focus({ preventScroll: true });
      } else {
        showFormError(message);
      }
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
      if (page === 'login') {
        await Backend.login({ email: values.email, password: values.password });
      } else {
        const created = await Backend.signup({
          name: values.name,
          email: values.email,
          password: values.password,
          role: values.role,
          plate: values.role === 'driver' ? values.plate : undefined
        });
        // Firebase links the Bus Plate ID during signup; the other backends
        // save it in a second step right after the account is created.
        if (values.role === 'driver' && (!created || created.busPlateNumber !== values.plate)) {
          try {
            await Backend.setBusPlate(values.plate);
          } catch (plateError) {
            try {
              window.sessionStorage.setItem(
                'waypoint.flash',
                `Your account was created, but the Bus Plate ID Number was not saved: ${plateError.message} Set it in your driver dashboard.`
              );
            } catch (storageError) {
              // Ignore storage restrictions; the driver can still set the plate on the map.
            }
          }
        }
      }
      redirectToMap();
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

  function focusPlateField() {
    if (!fields.plate) return;
    fields.plate.input.focus({ preventScroll: true });
    if (fields.plate.wrap && typeof fields.plate.wrap.scrollIntoView === 'function') {
      fields.plate.wrap.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  if (els.googleBtn) {
    els.googleBtn.addEventListener('click', async () => {
      if (busy) return;
      if (!Backend || typeof Backend.signInWithGoogle !== 'function') {
        showFormError('Google sign-in is not available right now. Reload the page and try again.');
        return;
      }

      // Google account creation on signup.html always requires an explicit
      // Passenger or Bus driver role choice before opening Google's chooser.
      let googlePayload;
      if (page === 'signup') {
        const role = selectedRole();
        if (!role) {
          setRoleError('Choose Passenger or Bus driver before continuing with Google.');
          focusRoleSelection();
          return;
        }
        if (role === 'driver') {
          const plate = googlePlateValue();
          if (!plate) {
            setFieldError('plate', 'Enter your Bus Plate Number to create a driver account with Google.');
            focusPlateField();
            return;
          }
          if (!PLATE_RE.test(plate) || (plate.match(/[A-Z0-9]/g) || []).length < 3) {
            setFieldError('plate', 'Enter a valid Bus Plate Number (4–15 characters: letters, numbers, spaces or hyphens).');
            focusPlateField();
            return;
          }
          googlePayload = { role, plate };
        } else {
          googlePayload = { role };
        }
      }

      hideFormError();
      busy = true;
      els.submit.disabled = true;
      setGoogleLoading(true);
      try {
        await Backend.init();
        await Backend.signInWithGoogle(googlePayload);
        redirectToMap();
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
    if (!user) {
      els.session.hidden = true;
      return;
    }
    els.session.hidden = false;
    els.sessionAvatar.textContent = initialsOf(user.name, user.email);
    els.sessionName.textContent = user.name || user.email;
    const extra = user.role === 'driver' && user.busPlateNumber ? ` · Bus ${user.busPlateNumber}` : '';
    els.sessionDetail.textContent = `${user.email} · ${roleLabel(user.role)}${extra}`;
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
    updateGoogleUi();
    await refreshSessionBanner();
    initialising = false;
  }

  boot();
})();
