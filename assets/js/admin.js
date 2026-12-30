/* ==========================================================================
   Waypoint Maps — Administrator dashboard (no map)
   - Guards the dashboard so only signed-in administrators can use it.
   - Lets an administrator set the Transportation Agency Name and upload an
     agency logo (PNG, JPG, or WebP, up to 600 KB) stored on their profile
     through assets/js/backend.js (Firebase, Node API, or local demo store).
   - Administrators never load or interact with the live map.
   ========================================================================== */

(() => {
  'use strict';

  const Backend = window.WaypointBackend;
  const $ = (selector, root = document) => root.querySelector(selector);
  const LOGIN_URL = new URL('../pages/login.html', window.location.href).href;
  const HOME_URL = new URL('../index.html', window.location.href).href;

  const MAX_AGENCY_NAME_LENGTH = 100;
  const MAX_LOGO_BYTES = 600 * 1024;
  const LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
  const LOGO_DATA_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

  const els = {
    loading: $('#admin-loading'),
    loadingText: $('#admin-loading span:last-child'),
    dashboard: $('#admin-dashboard'),
    welcome: $('#admin-welcome'),
    welcomeText: $('#admin-welcome-text'),
    error: $('#admin-error'),
    errorText: $('#admin-error-text'),
    avatar: $('#admin-avatar'),
    name: $('#admin-name'),
    email: $('#admin-email'),
    signoutButtons: Array.from(document.querySelectorAll('[data-admin-signout]')),
    sidebar: $('#admin-sidebar'),
    nav: $('#admin-nav'),
    navLinks: Array.from(document.querySelectorAll('[data-nav-link]')),
    sections: Array.from(document.querySelectorAll('[data-admin-section]')),
    navClose: $('#admin-nav-close'),
    scrim: $('#admin-scrim'),
    menuBtn: $('#admin-menu-btn'),
    breadcrumb: $('#admin-breadcrumb-current'),
    overviewAgencyName: $('#overview-agency-name'),
    overviewLogoStatus: $('#overview-logo-status'),
    accountName: $('#account-name'),
    accountEmail: $('#account-email'),
    accountAgency: $('#account-agency'),
    form: $('#agency-form'),
    nameField: $('.auth-field[data-field="agencyName"]'),
    nameInput: $('#agency-name'),
    nameError: $('#agency-name-error'),
    logoField: $('.admin-logo-field'),
    logoPicker: $('#logo-picker'),
    logoPreviewImg: $('#logo-preview-img'),
    logoPlaceholder: $('#logo-placeholder'),
    logoInput: $('#agency-logo-input'),
    logoUploadLabel: $('#logo-upload-label'),
    logoRemove: $('#logo-remove'),
    logoError: $('#logo-error'),
    save: $('#agency-save'),
    saveLabel: $('#agency-save-label'),
    saveStatus: $('#agency-save-status'),
    summary: $('#agency-summary'),
    summaryLogoImg: $('#summary-logo-img'),
    summaryLogoPlaceholder: $('#summary-logo-placeholder'),
    summaryName: $('#summary-name'),
    summaryStatus: $('#summary-status'),
    summaryLogoStatus: $('#summary-logo-status'),
    summaryAccount: $('#summary-account'),
    modeNote: $('#admin-mode-note')
  };

  const state = {
    user: null,
    logo: null,
    savedName: '',
    savedLogo: null,
    saving: false,
    signingOut: false,
    ready: false,
    navOpen: false,
    activeSection: 'overview',
    navLockUntil: 0
  };

  /* ------------------------------------------------------------------------
     Small helpers
     ------------------------------------------------------------------------ */

  function normalizeName(value) {
    return String(value || '').trim().replace(/\s+/g, ' ');
  }

  function initialsOf(name, email) {
    const source = String(name || email || 'Administrator').trim();
    const parts = source.split(/[\s._-]+/).filter(Boolean);
    const letters = parts.slice(0, 2).map((part) => part[0]).join('');
    return (letters || 'A').toUpperCase();
  }

  function showTopError(message) {
    if (!els.error || !els.errorText) return;
    els.errorText.textContent = message || 'Something went wrong. Please try again.';
    els.error.hidden = false;
  }

  function hideTopError() {
    if (!els.error) return;
    els.error.hidden = true;
    if (els.errorText) els.errorText.textContent = '';
  }

  function showWelcome(message) {
    if (!els.welcome || !els.welcomeText) return;
    els.welcomeText.textContent = message;
    els.welcome.hidden = false;
  }

  function hideWelcome() {
    if (els.welcome) els.welcome.hidden = true;
  }

  function setNameError(message) {
    const hasError = Boolean(message);
    if (els.nameError) {
      els.nameError.textContent = message || '';
      els.nameError.hidden = !hasError;
    }
    if (els.nameField) els.nameField.classList.toggle('has-error', hasError);
    if (els.nameInput) els.nameInput.setAttribute('aria-invalid', hasError ? 'true' : 'false');
  }

  function setLogoError(message) {
    const hasError = Boolean(message);
    if (els.logoError) {
      els.logoError.textContent = message || '';
      els.logoError.hidden = !hasError;
    }
    if (els.logoField) els.logoField.classList.toggle('has-error', hasError);
    if (els.logoInput) els.logoInput.setAttribute('aria-invalid', hasError ? 'true' : 'false');
  }

  function setSaveStatus(stateName, message) {
    if (!els.saveStatus) return;
    els.saveStatus.dataset.state = stateName || '';
    els.saveStatus.textContent = message || '';
  }

  function setSaving(loading) {
    state.saving = loading;
    if (els.save) {
      els.save.disabled = loading;
      els.save.classList.toggle('is-loading', loading);
      els.save.setAttribute('aria-busy', loading ? 'true' : 'false');
    }
    if (els.saveLabel) els.saveLabel.textContent = loading ? 'Saving…' : 'Save agency setup';
  }

  function isAuthError(error) {
    return Boolean(error && (error.status === 401 || error.code === 'UNAUTHENTICATED'));
  }

  function rememberRoleHint(role) {
    try {
      if (role === 'admin') window.localStorage.setItem('waypoint.role.v1', 'admin');
      else if (window.localStorage.getItem('waypoint.role.v1') === 'admin') window.localStorage.removeItem('waypoint.role.v1');
    } catch (error) {
      // Storage can be unavailable in locked-down browsers.
    }
  }

  /* ------------------------------------------------------------------------
     Rendering
     ------------------------------------------------------------------------ */

  function renderAccount() {
    const user = state.user;
    if (!user) return;
    if (els.avatar) els.avatar.textContent = initialsOf(user.name, user.email);
    if (els.name) els.name.textContent = user.name || 'Administrator';
    if (els.email) els.email.textContent = user.email || '';
    if (els.accountName) els.accountName.textContent = user.name || 'Administrator';
    if (els.accountEmail) els.accountEmail.textContent = user.email || '—';
  }

  function renderDraftLogo() {
    const hasLogo = Boolean(state.logo);
    if (els.logoPreviewImg) {
      els.logoPreviewImg.hidden = !hasLogo;
      if (hasLogo) els.logoPreviewImg.src = state.logo;
      else els.logoPreviewImg.removeAttribute('src');
    }
    if (els.logoPlaceholder) els.logoPlaceholder.hidden = hasLogo;
    if (els.logoPicker) els.logoPicker.dataset.state = hasLogo ? 'ready' : 'empty';
    if (els.logoRemove) els.logoRemove.hidden = !hasLogo;
    if (els.logoUploadLabel) els.logoUploadLabel.textContent = hasLogo ? 'Replace logo' : 'Choose logo';
  }

  function renderSummary(user) {
    if (!els.summary) return;
    const name = user && user.agencyName ? user.agencyName : '';
    const logo = user && user.agencyLogo ? user.agencyLogo : '';
    els.summary.dataset.state = name ? 'ready' : 'empty';
    if (els.summaryName) els.summaryName.textContent = name || 'Not set up yet';
    if (els.summaryStatus) {
      if (!name) {
        els.summaryStatus.textContent = 'Add a name and logo, then save.';
      } else if (logo) {
        els.summaryStatus.textContent = 'Agency name and logo are saved.';
      } else {
        els.summaryStatus.textContent = 'Agency name saved. Upload a logo to complete your setup.';
      }
    }
    if (els.summaryLogoImg) {
      els.summaryLogoImg.hidden = !logo;
      if (logo) {
        els.summaryLogoImg.src = logo;
        els.summaryLogoImg.alt = name ? `${name} logo` : 'Transportation agency logo';
      } else {
        els.summaryLogoImg.removeAttribute('src');
        els.summaryLogoImg.alt = '';
      }
    }
    if (els.summaryLogoPlaceholder) els.summaryLogoPlaceholder.hidden = Boolean(logo);
    if (els.summaryLogoStatus) els.summaryLogoStatus.textContent = logo ? 'Logo uploaded' : 'No logo uploaded';
    if (els.summaryAccount) {
      els.summaryAccount.textContent = user && user.email ? user.email : 'Administrator';
    }
    if (els.overviewAgencyName) els.overviewAgencyName.textContent = name || 'Not set up yet';
    if (els.overviewLogoStatus) els.overviewLogoStatus.textContent = logo ? 'Logo uploaded' : 'Not uploaded';
    if (els.accountAgency) els.accountAgency.textContent = name || 'Not set up yet';
  }

  function isDirty() {
    const name = normalizeName(els.nameInput ? els.nameInput.value : '');
    return name !== state.savedName || (state.logo || null) !== (state.savedLogo || null);
  }

  function updateDirtyState() {
    if (!state.ready || state.saving) return;
    if (isDirty()) {
      setSaveStatus('dirty', 'Unsaved changes');
    } else {
      setSaveStatus('', '');
    }
  }

  function fillForm(user) {
    state.savedName = user.agencyName || '';
    state.savedLogo = user.agencyLogo || null;
    state.logo = state.savedLogo;
    if (els.nameInput) els.nameInput.value = state.savedName;
    setNameError('');
    setLogoError('');
    renderDraftLogo();
    renderSummary(user);
    setSaveStatus('', '');
  }

  /* ------------------------------------------------------------------------
     Agency logo upload
     ------------------------------------------------------------------------ */

  function handleLogoFile(file) {
    setLogoError('');
    if (!file) return;
    if (!LOGO_TYPES.has(file.type)) {
      setLogoError('Choose a PNG, JPG, or WebP image for your agency logo.');
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setLogoError('Agency logo must be 600 KB or smaller. Choose a smaller image.');
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => {
      setLogoError('That logo could not be read. Try another image.');
    };
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!LOGO_DATA_RE.test(result)) {
        setLogoError('Choose a PNG, JPG, or WebP image for your agency logo.');
        return;
      }
      state.logo = result;
      renderDraftLogo();
      updateDirtyState();
    };
    reader.readAsDataURL(file);
  }

  /* ------------------------------------------------------------------------
     Save
     ------------------------------------------------------------------------ */

  async function handleSubmit(event) {
    event.preventDefault();
    if (state.saving || !state.user || !Backend) return;
    hideTopError();

    const agencyName = normalizeName(els.nameInput ? els.nameInput.value : '');
    if (agencyName.length < 2 || agencyName.length > MAX_AGENCY_NAME_LENGTH) {
      setNameError(`Transportation agency name must be 2–${MAX_AGENCY_NAME_LENGTH} characters.`);
      if (els.nameInput) els.nameInput.focus();
      return;
    }
    if (state.logo && !LOGO_DATA_RE.test(state.logo)) {
      setLogoError('Choose a PNG, JPG, or WebP image for your agency logo.');
      return;
    }
    setNameError('');
    setLogoError('');
    setSaving(true);
    setSaveStatus('', 'Saving agency setup…');

    try {
      const updated = await Backend.setAgencyProfile({
        agencyName,
        agencyLogo: state.logo || null
      });
      const saved = updated && typeof updated === 'object' ? updated : {
        ...state.user,
        agencyName,
        agencyLogo: state.logo || null
      };
      state.user = saved;
      state.savedName = saved.agencyName || agencyName;
      state.savedLogo = saved.agencyLogo || null;
      state.logo = state.savedLogo;
      if (els.nameInput) els.nameInput.value = state.savedName;
      renderDraftLogo();
      renderSummary(state.user);
      renderAccount();
      hideWelcome();
      setSaveStatus('saved', 'Agency setup saved.');
    } catch (error) {
      if (isAuthError(error)) {
        window.location.replace(LOGIN_URL);
        return;
      }
      setSaveStatus('', '');
      if (error && error.code === 'INVALID_AGENCY_NAME') {
        setNameError(error.message || 'Enter a valid transportation agency name.');
        if (els.nameInput) els.nameInput.focus();
      } else if (error && error.code === 'INVALID_AGENCY_LOGO') {
        setLogoError(error.message || 'Choose a PNG, JPG, or WebP logo up to 600 KB.');
        if (els.logoInput) els.logoInput.focus();
      } else {
        showTopError((error && error.message) || 'Agency setup could not be saved. Please try again.');
      }
    } finally {
      setSaving(false);
    }
  }

  /* ------------------------------------------------------------------------
     Navigation and sign-out
     ------------------------------------------------------------------------ */

  function setNavOpen(open, restoreFocus) {
    const next = Boolean(open);
    state.navOpen = next;
    document.body.classList.toggle('admin-nav-open', next);
    if (els.menuBtn) els.menuBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
    if (els.scrim) els.scrim.hidden = !next;
    if (els.sidebar) els.sidebar.classList.toggle('is-open', next);
    if (next) {
      if (els.navClose) window.requestAnimationFrame(() => els.navClose.focus());
    } else if (restoreFocus && els.menuBtn && window.matchMedia('(max-width: 960px)').matches) {
      els.menuBtn.focus();
    }
  }

  function setActiveSection(id) {
    if (!id) return;
    state.activeSection = id;
    let title = '';
    const section = els.sections.find((item) => item.id === id);
    if (section) title = section.dataset.navTitle || '';
    els.navLinks.forEach((link) => {
      const active = link.dataset.navLink === id;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
    if (els.breadcrumb && title) els.breadcrumb.textContent = title;
  }

  function detectActiveSection() {
    if (!els.sections.length) return;
    if (Date.now() < state.navLockUntil) return;
    const marker = window.scrollY + Math.min(window.innerHeight * 0.32, 240);
    const canScroll = document.documentElement.scrollHeight > window.innerHeight + 8;
    const atBottom = canScroll && (window.innerHeight + window.scrollY) >= (document.documentElement.scrollHeight - 8);
    let current = els.sections[0].id;
    if (atBottom) {
      current = els.sections[els.sections.length - 1].id;
    } else {
      els.sections.forEach((section) => {
        const top = section.getBoundingClientRect().top + window.scrollY;
        if (top <= marker) current = section.id;
      });
    }
    if (current !== state.activeSection) setActiveSection(current);
  }

  let scrollTicking = false;
  window.addEventListener('scroll', () => {
    if (scrollTicking || !state.ready) return;
    scrollTicking = true;
    window.requestAnimationFrame(() => {
      scrollTicking = false;
      detectActiveSection();
    });
  }, { passive: true });

  window.addEventListener('resize', () => {
    if (state.navOpen && !window.matchMedia('(max-width: 960px)').matches) setNavOpen(false, false);
    detectActiveSection();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.navOpen) {
      event.preventDefault();
      setNavOpen(false, true);
    }
  });

  if (els.menuBtn) {
    els.menuBtn.addEventListener('click', () => setNavOpen(!state.navOpen, true));
  }
  if (els.navClose) {
    els.navClose.addEventListener('click', () => setNavOpen(false, true));
  }
  if (els.scrim) {
    els.scrim.addEventListener('click', () => setNavOpen(false, true));
  }
  // Keep the highlight steady while smooth-scrolling to an in-page section.
  document.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener('click', () => {
      const id = (link.getAttribute('href') || '').slice(1);
      if (!id || !els.sections.some((section) => section.id === id)) return;
      state.navLockUntil = Date.now() + 800;
      setActiveSection(id);
      if (state.navOpen) setNavOpen(false, false);
    });
  });

  function setSignoutBusy(busy) {
    els.signoutButtons.forEach((button) => {
      button.disabled = busy;
      button.classList.toggle('is-loading', busy);
      button.setAttribute('aria-busy', busy ? 'true' : 'false');
    });
  }

  async function handleSignout() {
    if (!Backend || state.signingOut) return;
    state.signingOut = true;
    setSignoutBusy(true);
    try {
      await Backend.logout();
    } catch (error) {
      // Signing out locally still succeeds when the server is unreachable.
    }
    rememberRoleHint('guest');
    window.location.replace(LOGIN_URL);
  }

  els.signoutButtons.forEach((button) => {
    button.addEventListener('click', handleSignout);
  });

  /* ------------------------------------------------------------------------
     Event wiring
     ------------------------------------------------------------------------ */

  if (els.form) els.form.addEventListener('submit', handleSubmit);

  if (els.nameInput) {
    els.nameInput.addEventListener('input', () => {
      setNameError('');
      hideTopError();
      updateDirtyState();
    });
    els.nameInput.addEventListener('blur', () => {
      const normalized = normalizeName(els.nameInput.value);
      if (els.nameInput.value !== normalized) els.nameInput.value = normalized;
      updateDirtyState();
    });
  }

  if (els.logoInput) {
    els.logoInput.addEventListener('change', () => {
      const file = els.logoInput.files && els.logoInput.files[0];
      els.logoInput.value = '';
      hideTopError();
      handleLogoFile(file);
    });
  }

  if (els.logoRemove) {
    els.logoRemove.addEventListener('click', () => {
      setLogoError('');
      hideTopError();
      state.logo = null;
      renderDraftLogo();
      updateDirtyState();
      if (els.logoInput) els.logoInput.focus({ preventScroll: true });
    });
  }

  if (els.logoPicker) {
    ['dragenter', 'dragover'].forEach((type) => {
      els.logoPicker.addEventListener(type, (event) => {
        if (!event.dataTransfer) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        els.logoPicker.classList.add('is-dragover');
      });
    });
    els.logoPicker.addEventListener('dragleave', (event) => {
      if (event.relatedTarget && els.logoPicker.contains(event.relatedTarget)) return;
      els.logoPicker.classList.remove('is-dragover');
    });
    els.logoPicker.addEventListener('drop', (event) => {
      if (!event.dataTransfer) return;
      event.preventDefault();
      els.logoPicker.classList.remove('is-dragover');
      const file = event.dataTransfer.files && event.dataTransfer.files[0];
      hideTopError();
      handleLogoFile(file);
    });
  }

  /* ------------------------------------------------------------------------
     Boot
     ------------------------------------------------------------------------ */

  function stripWelcomeParam() {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('welcome')) return;
    params.delete('welcome');
    const query = params.toString();
    try {
      window.history.replaceState(null, '', window.location.pathname + (query ? `?${query}` : ''));
    } catch (error) {
      // History API can be restricted in sandboxed previews; harmless.
    }
  }

  function failBoot(message) {
    if (els.loadingText) els.loadingText.textContent = message;
    if (els.loading) {
      const spinner = els.loading.querySelector('.spinner');
      if (spinner) spinner.hidden = true;
    }
  }

  async function boot() {
    if (!Backend) {
      failBoot('The account service could not be loaded. Reload the page and try again.');
      return;
    }
    try {
      await Backend.init();
    } catch (error) {
      // Requests below will surface a message if the backend is unreachable.
    }
    if (Backend.getMode() === 'local' && els.modeNote) els.modeNote.hidden = false;

    let user = null;
    try {
      user = await Backend.me();
    } catch (error) {
      user = null;
    }

    if (!user) {
      rememberRoleHint('guest');
      window.location.replace(LOGIN_URL);
      return;
    }
    if (user.role !== 'admin') {
      rememberRoleHint(user.role);
      window.location.replace(HOME_URL);
      return;
    }

    state.user = user;
    state.ready = true;
    rememberRoleHint('admin');
    renderAccount();
    fillForm(user);
    if (els.loading) els.loading.hidden = true;
    if (els.dashboard) els.dashboard.hidden = false;
    document.body.dataset.role = 'admin';

    detectActiveSection();
    const initialHash = window.location.hash ? window.location.hash.slice(1) : '';
    if (initialHash && els.sections.some((section) => section.id === initialHash)) {
      state.navLockUntil = Date.now() + 800;
      setActiveSection(initialHash);
      window.requestAnimationFrame(() => {
        const target = document.getElementById(initialHash);
        if (target) target.scrollIntoView({ block: 'start' });
      });
    }

    const params = new URLSearchParams(window.location.search);
    const hasWelcome = params.has('welcome');
    if (hasWelcome) {
      stripWelcomeParam();
      if (user.agencyName) {
        showWelcome(`Signed in as administrator for ${user.agencyName}. You can update your agency setup below.`);
      } else {
        showWelcome('Welcome! Set your transportation agency name and upload your agency logo below.');
      }
    }
  }

  // Debug / integration handle (mirrors window.__WM_DEBUG__ from app.js).
  window.WaypointAdmin = {
    getUser: () => (state.user ? { ...state.user } : null),
    isDirty,
    getDraft: () => ({
      agencyName: normalizeName(els.nameInput ? els.nameInput.value : ''),
      logo: state.logo || null
    })
  };

  boot();
})();
