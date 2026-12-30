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
  const PASSWORD_RE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9\s]).{8,128}$/;
  const PASSWORD_MESSAGE = 'Password must contain at least 8 characters, including uppercase, lowercase, a number, and a special character.';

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
    agencyAdminCount: $('#agency-admin-count'),
    agencyDriverCount: $('#agency-driver-count'),
    navPending: $('#admin-nav-pending'),
    driversChip: $('#drivers-section-chip'),
    driversChipText: $('#drivers-chip-text'),
    driversRefresh: $('#drivers-refresh'),
    driversAgencyNote: $('#drivers-agency-note'),
    driversFeedback: $('#drivers-feedback'),
    driversLoading: $('#drivers-loading'),
    driversEmpty: $('#drivers-empty'),
    driversEmptyTitle: $('#drivers-empty-title'),
    driversEmptyText: $('#drivers-empty-text'),
    driversTableWrap: $('#drivers-table-wrap'),
    driversList: $('#drivers-list'),
    driversCardSubtitle: $('#drivers-card-subtitle'),
    driverDialog: $('#driver-dialog'),
    driverEditForm: $('#driver-edit-form'),
    driverDialogKicker: $('#driver-dialog-kicker'),
    driverDialogTitle: $('#driver-dialog-title'),
    driverDialogClose: $('#driver-dialog-close'),
    driverEditFields: $('#driver-edit-fields'),
    driverEditName: $('#driver-edit-name'),
    driverEditPlate: $('#driver-edit-plate'),
    driverEditEmail: $('#driver-edit-email'),
    driverDeleteCopy: $('#driver-delete-copy'),
    driverDeleteName: $('#driver-delete-name'),
    driverDialogError: $('#driver-dialog-error'),
    driverDialogCancel: $('#driver-dialog-cancel'),
    driverDialogSave: $('#driver-dialog-save'),
    driverDialogDelete: $('#driver-dialog-delete'),
    accountMembersRefresh: $('#account-members-refresh'),
    accountMembersSubtitle: $('#account-members-subtitle'),
    accountMembersEmpty: $('#account-members-empty'),
    accountMembersTableWrap: $('#account-members-table-wrap'),
    accountMembersList: $('#account-members-list'),
    memberDialog: $('#admin-member-dialog'),
    memberForm: $('#admin-member-form'),
    memberDialogKicker: $('#admin-member-dialog-kicker'),
    memberDialogTitle: $('#admin-member-dialog-title'),
    memberDialogClose: $('#admin-member-dialog-close'),
    memberEditFields: $('#admin-member-edit-fields'),
    memberEditName: $('#admin-member-edit-name'),
    memberEditEmail: $('#admin-member-edit-email'),
    memberDeleteCopy: $('#admin-member-delete-copy'),
    memberDeleteName: $('#admin-member-delete-name'),
    memberDialogError: $('#admin-member-dialog-error'),
    memberDialogCancel: $('#admin-member-dialog-cancel'),
    memberDialogSave: $('#admin-member-dialog-save'),
    memberDialogDelete: $('#admin-member-dialog-delete'),
    profileDialog: $('#admin-profile-dialog'),
    profileForm: $('#admin-profile-form'),
    profileDialogClose: $('#admin-profile-dialog-close'),
    profileAvatar: $('#admin-profile-avatar'),
    profileName: $('#admin-profile-name'),
    profileEmail: $('#admin-profile-email'),
    profileEmailReadonly: $('#admin-profile-email-readonly'),
    profileNameInput: $('#admin-profile-name-input'),
    profileAgency: $('#admin-profile-agency'),
    profileError: $('#admin-profile-error'),
    profileCancel: $('#admin-profile-dialog-cancel'),
    profileSave: $('#admin-profile-dialog-save'),
    profilePasswordForm: $('#admin-profile-password-form'),
    profilePasswordToggle: $('#admin-profile-password-toggle'),
    profilePasswordFields: $('#admin-profile-password-fields'),
    profilePasswordCancel: $('#admin-profile-password-cancel'),
    profileCurrentPassword: $('#admin-profile-current-password'),
    profileNewPassword: $('#admin-profile-new-password'),
    profileConfirmPassword: $('#admin-profile-confirm-password'),
    profilePasswordBtn: $('#admin-profile-password-btn'),
    form: $('#agency-form'),
    agencyEditBtn: $('#agency-edit-btn'),
    agencyEditPanel: $('#agency-edit-panel'),
    agencyEditCancel: $('#agency-edit-cancel'),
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
    drivers: [],
    driversLoaded: false,
    driversLoading: false,
    driversError: '',
    driversFetchedAt: 0,
    driversRenderKey: '',
    driversFeedback: null,
    driversFeedbackTimer: null,
    reviewingKey: '',
    driverDialogMode: '',
    driverDialogDriverId: '',
    driverDialogBusy: false,
    driversPollTimer: null,
    profileSaving: false,
    profilePasswordBusy: false,
    admins: [],
    adminsLoaded: false,
    adminsLoading: false,
    adminsError: '',
    adminsFetchedAt: 0,
    adminsRenderKey: '',
    memberReviewingKey: '',
    memberDialogMode: '',
    memberDialogMemberId: '',
    memberDialogBusy: false
  };

  /* ------------------------------------------------------------------------
     Small helpers
     ------------------------------------------------------------------------ */

  function normalizeName(value) {
    return String(value || '').trim().replace(/\s+/g, ' ');
  }

  function normalizePlateValue(value) {
    return String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();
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

  function normalizeDriverStatus(value) {
    return value === 'pending' || value === 'approved' || value === 'rejected' ? value : 'none';
  }

  function normalizeDriverRequest(driver) {
    const source = driver && typeof driver === 'object' ? driver : {};
    return {
      id: String(source.id || '').trim(),
      name: String(source.name || 'Unknown driver'),
      email: String(source.email || ''),
      busPlateNumber: source.busPlateNumber || null,
      travelActive: Boolean(source.travelActive),
      agencyId: source.agencyId || null,
      agencyName: source.agencyName || null,
      agencyApprovalStatus: normalizeDriverStatus(source.agencyApprovalStatus),
      agencyRequestedAt: Number.isFinite(Number(source.agencyRequestedAt)) && Number(source.agencyRequestedAt) > 0
        ? Number(source.agencyRequestedAt)
        : null,
      agencyReviewedAt: Number.isFinite(Number(source.agencyReviewedAt)) && Number(source.agencyReviewedAt) > 0
        ? Number(source.agencyReviewedAt)
        : null,
      updatedAt: Number(source.updatedAt) || 0
    };
  }

  function formatRequestTime(timestamp) {
    const value = Number(timestamp);
    if (!Number.isFinite(value) || value <= 0) return 'Recently';
    try {
      return new Date(value).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
      });
    } catch (error) {
      return 'Recently';
    }
  }

  function driverStatusLabel(status) {
    if (status === 'approved') return 'Approved';
    if (status === 'rejected') return 'Rejected';
    if (status === 'pending') return 'Pending approval';
    return 'Not requested';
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
    renderProfileIdentity();
  }

  function renderProfileIdentity() {
    const user = state.user;
    if (!user) return;
    const initials = initialsOf(user.name, user.email);
    if (els.profileAvatar) els.profileAvatar.textContent = initials;
    if (els.profileName) els.profileName.textContent = user.name || 'Administrator';
    if (els.profileEmail) els.profileEmail.textContent = user.email || '—';
    if (els.profileEmailReadonly) els.profileEmailReadonly.textContent = user.email || '—';
    if (els.profileAgency) els.profileAgency.textContent = user.agencyName || 'Not set up yet';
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
  }

  /* ------------------------------------------------------------------------
     Driver approvals
     ------------------------------------------------------------------------ */

  function createElement(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function setDriversFeedback(kind, text) {
    if (state.driversFeedbackTimer !== null) {
      window.clearTimeout(state.driversFeedbackTimer);
      state.driversFeedbackTimer = null;
    }
    state.driversFeedback = text ? { kind: kind || 'info', text } : null;
    if (text) {
      state.driversFeedbackTimer = window.setTimeout(() => {
        state.driversFeedbackTimer = null;
        state.driversFeedback = null;
        if (state.ready) renderDrivers();
      }, 6000);
    }
    if (state.ready) renderDrivers();
  }

  function buildDriverRow(driver) {
    const status = normalizeDriverStatus(driver.agencyApprovalStatus);
    const row = createElement('tr', 'driver-request');
    row.dataset.driverId = driver.id;
    row.dataset.status = status;

    const plateCell = createElement('td', 'driver-cell driver-cell--plate');
    plateCell.appendChild(
      driver.busPlateNumber
        ? createElement('span', 'driver-plate', driver.busPlateNumber)
        : createElement('span', 'driver-empty-value', '—')
    );

    const nameCell = createElement('td', 'driver-cell driver-cell--name');
    const nameText = createElement('strong', 'driver-row-name', driver.name || 'Unknown driver');
    nameText.title = driver.name || 'Unknown driver';
    nameCell.appendChild(nameText);

    const emailCell = createElement('td', 'driver-cell driver-cell--email');
    const emailText = createElement('span', 'driver-row-email', driver.email || '—');
    emailText.title = driver.email || '';
    emailCell.appendChild(emailText);

    const travelCell = createElement('td', 'driver-cell driver-cell--travel');
    travelCell.dataset.travel = driver.travelActive ? 'on' : 'off';
    const travelBadge = createElement('span', 'admin-travel-status', driver.travelActive ? 'ON TRAVEL' : 'OFF TRAVEL');
    travelCell.appendChild(travelBadge);

    const actionCell = createElement('td', 'driver-cell driver-cell--action');
    const actions = createElement('div', 'driver-request-actions');
    const busy = Boolean(state.reviewingKey) || Boolean(state.driverDialogBusy);
    const approvingKey = `${driver.id}:approved`;
    const approving = state.reviewingKey === approvingKey;
    const approved = status === 'approved';

    const approveBtn = createElement(
      'button',
      `admin-review-btn is-approve${approved ? ' is-current' : ''}${approving ? ' is-loading' : ''}`,
      approving ? 'APPROVING…' : 'APPROVED'
    );
    approveBtn.type = 'button';
    approveBtn.dataset.driverAction = 'approved';
    approveBtn.dataset.driverId = driver.id;
    approveBtn.disabled = busy || approved;
    approveBtn.setAttribute('aria-label', approved ? `${driver.name} is approved` : `Approve ${driver.name}`);
    approveBtn.setAttribute('aria-pressed', approved ? 'true' : 'false');
    approveBtn.title = driverStatusLabel(status);
    if (approving) {
      approveBtn.classList.add('is-loading');
      approveBtn.setAttribute('aria-busy', 'true');
    }

    const editBtn = createElement('button', 'admin-review-btn is-edit', 'EDIT');
    editBtn.type = 'button';
    editBtn.dataset.driverAction = 'edit';
    editBtn.dataset.driverId = driver.id;
    editBtn.disabled = busy;
    editBtn.setAttribute('aria-label', `Edit ${driver.name}`);

    const deleteBtn = createElement('button', 'admin-review-btn is-delete', 'DELETE');
    deleteBtn.type = 'button';
    deleteBtn.dataset.driverAction = 'delete';
    deleteBtn.dataset.driverId = driver.id;
    deleteBtn.disabled = busy;
    deleteBtn.setAttribute('aria-label', `Delete ${driver.name}`);

    actions.append(approveBtn, editBtn, deleteBtn);
    actionCell.appendChild(actions);
    row.append(plateCell, nameCell, emailCell, travelCell, actionCell);
    return row;
  }

  function setDriverDialogError(message) {
    if (!els.driverDialogError) return;
    els.driverDialogError.textContent = message || '';
    els.driverDialogError.hidden = !message;
  }

  function updateDriverDialogBusy() {
    const busy = Boolean(state.driverDialogBusy);
    const mode = state.driverDialogMode;
    if (els.driverDialogSave) {
      els.driverDialogSave.disabled = busy;
      els.driverDialogSave.textContent = busy && mode === 'edit' ? 'Saving…' : 'Save changes';
    }
    if (els.driverDialogDelete) {
      els.driverDialogDelete.disabled = busy;
      els.driverDialogDelete.textContent = busy && mode === 'delete' ? 'REMOVING…' : 'DELETE';
    }
    if (els.driverDialogCancel) els.driverDialogCancel.disabled = busy;
    if (els.driverDialogClose) els.driverDialogClose.disabled = busy;
    if (els.driverEditName) els.driverEditName.disabled = busy;
    if (els.driverEditPlate) els.driverEditPlate.disabled = busy;
  }

  function closeDriverDialog() {
    if (!els.driverDialog || state.driverDialogBusy) return;
    if (typeof els.driverDialog.close === 'function' && els.driverDialog.open) {
      els.driverDialog.close();
    } else {
      els.driverDialog.removeAttribute('open');
    }
    state.driverDialogMode = '';
    state.driverDialogDriverId = '';
    setDriverDialogError('');
  }

  function openDriverDialog(mode, driverId) {
    if (!els.driverDialog || state.driverDialogBusy) return;
    const driver = state.drivers.find((item) => item.id === driverId);
    if (!driver) return;
    const editing = mode === 'edit';
    state.driverDialogMode = editing ? 'edit' : 'delete';
    state.driverDialogDriverId = driver.id;
    state.driverDialogBusy = false;
    setDriverDialogError('');
    if (els.driverDialogKicker) els.driverDialogKicker.textContent = editing ? 'Edit driver' : 'Remove driver';
    if (els.driverDialogTitle) els.driverDialogTitle.textContent = editing ? 'Edit driver' : 'Remove driver';
    if (els.driverEditFields) els.driverEditFields.hidden = !editing;
    if (els.driverDeleteCopy) els.driverDeleteCopy.hidden = editing;
    if (els.driverDialogSave) els.driverDialogSave.hidden = !editing;
    if (els.driverDialogDelete) els.driverDialogDelete.hidden = editing;
    if (els.driverDeleteName) els.driverDeleteName.textContent = driver.name || 'this driver';
    if (els.driverEditName) els.driverEditName.value = driver.name || '';
    if (els.driverEditPlate) els.driverEditPlate.value = driver.busPlateNumber || '';
    if (els.driverEditEmail) els.driverEditEmail.textContent = driver.email || 'No email on file';
    updateDriverDialogBusy();
    if (typeof els.driverDialog.showModal === 'function') {
      if (!els.driverDialog.open) els.driverDialog.showModal();
    } else {
      els.driverDialog.setAttribute('open', '');
    }
    if (editing && els.driverEditName) window.setTimeout(() => els.driverEditName.focus(), 30);
  }

  async function handleDriverEditSubmit(event) {
    event.preventDefault();
    if (state.driverDialogBusy || state.driverDialogMode !== 'edit' || !Backend) return;
    const driverId = state.driverDialogDriverId;
    const driver = state.drivers.find((item) => item.id === driverId);
    if (!driver) return;
    const name = normalizeName(els.driverEditName ? els.driverEditName.value : '');
    if (name.length < 2 || name.length > 60) {
      setDriverDialogError('Enter a driver name (2–60 characters).');
      if (els.driverEditName) els.driverEditName.focus();
      return;
    }
    const plate = normalizePlateValue(els.driverEditPlate ? els.driverEditPlate.value : '');
    if (plate && (plate.length < 4 || plate.length > 15)) {
      setDriverDialogError('Plate number must be 4–15 characters.');
      if (els.driverEditPlate) els.driverEditPlate.focus();
      return;
    }
    state.driverDialogBusy = true;
    updateDriverDialogBusy();
    setDriverDialogError('');
    let updatedName = '';
    try {
      const updated = await Backend.updateAgencyDriver(driverId, {
        name,
        busPlateNumber: plate || null
      });
      if (!state.user || state.user.role !== 'admin') return;
      const merged = normalizeDriverRequest({
        ...driver,
        ...(updated && typeof updated === 'object' ? updated : {}),
        name: updated && updated.name ? updated.name : name,
        busPlateNumber: Object.prototype.hasOwnProperty.call(updated || {}, 'busPlateNumber')
          ? updated.busPlateNumber
          : (plate || null)
      });
      state.drivers = state.drivers.map((item) => (item.id === driverId ? merged : item));
      state.driversFetchedAt = Date.now();
      updatedName = merged.name;
    } catch (error) {
      if (isAuthError(error)) {
        window.location.replace(LOGIN_URL);
        return;
      }
      setDriverDialogError((error && error.message) || 'Could not update this driver. Please try again.');
      return;
    } finally {
      state.driverDialogBusy = false;
      updateDriverDialogBusy();
      if (state.ready) renderDrivers();
    }
    closeDriverDialog();
    setDriversFeedback('success', `Updated ${updatedName}.`);
  }

  async function handleDriverDeleteConfirm() {
    if (state.driverDialogBusy || state.driverDialogMode !== 'delete' || !Backend) return;
    const driverId = state.driverDialogDriverId;
    const driver = state.drivers.find((item) => item.id === driverId);
    if (!driver) return;
    const removedName = driver.name || 'Driver';
    state.driverDialogBusy = true;
    updateDriverDialogBusy();
    setDriverDialogError('');
    try {
      await Backend.deleteAgencyDriver(driverId);
      if (!state.user || state.user.role !== 'admin') return;
      state.drivers = state.drivers.filter((item) => item.id !== driverId);
      state.driversFetchedAt = Date.now();
    } catch (error) {
      if (isAuthError(error)) {
        window.location.replace(LOGIN_URL);
        return;
      }
      if (error && error.code === 'DRIVER_NOT_FOUND') loadDrivers({ force: true, silent: true });
      setDriverDialogError((error && error.message) || 'Could not remove this driver. Please try again.');
      return;
    } finally {
      state.driverDialogBusy = false;
      updateDriverDialogBusy();
      if (state.ready) renderDrivers();
    }
    closeDriverDialog();
    setDriversFeedback('success', `Removed ${removedName} from your agency.`);
  }

  function renderDrivers() {
    renderAccountMembers();
    const drivers = state.drivers;
    const pendingCount = drivers.filter((driver) => driver.agencyApprovalStatus === 'pending').length;
    const hasAgency = Boolean(state.user && state.user.agencyName);

    if (els.navPending) {
      els.navPending.hidden = pendingCount === 0;
      els.navPending.textContent = pendingCount > 9 ? '9+' : String(pendingCount);
    }
    if (els.driversChipText) els.driversChipText.textContent = `${pendingCount} pending`;
    if (els.driversChip) els.driversChip.classList.toggle('is-idle', pendingCount === 0);

    if (els.driversAgencyNote) els.driversAgencyNote.hidden = hasAgency;
    if (els.driversCardSubtitle) {
      els.driversCardSubtitle.textContent = hasAgency
        ? `Drivers linked to ${state.user.agencyName}.`
        : 'Save your agency name to add drivers.';
    }

    if (els.driversRefresh) {
      els.driversRefresh.disabled = state.driversLoading;
      els.driversRefresh.classList.toggle('is-spinning', state.driversLoading);
      els.driversRefresh.setAttribute('aria-busy', state.driversLoading ? 'true' : 'false');
    }

    if (els.driversFeedback) {
      const feedback = state.driversFeedback;
      els.driversFeedback.hidden = !feedback || !feedback.text;
      els.driversFeedback.dataset.kind = feedback ? feedback.kind : '';
      els.driversFeedback.textContent = feedback && feedback.text ? feedback.text : '';
    }

    const showLoading = state.driversLoading && !state.driversLoaded && !drivers.length;
    if (els.driversLoading) els.driversLoading.hidden = !showLoading;

    const hasLoadError = Boolean(state.driversError) && !state.driversLoaded;
    const showEmpty = !showLoading && (hasLoadError || (state.driversLoaded && !drivers.length));
    if (els.driversEmpty) els.driversEmpty.hidden = !showEmpty;
    if (els.driversEmptyTitle) {
      if (hasLoadError) els.driversEmptyTitle.textContent = 'Could not load drivers';
      else if (!hasAgency) els.driversEmptyTitle.textContent = 'Set up your agency first';
      else els.driversEmptyTitle.textContent = 'No drivers yet';
    }
    if (els.driversEmptyText) {
      if (hasLoadError) {
        els.driversEmptyText.textContent = state.driversError || 'Check your connection and press Refresh to try again.';
      } else if (!hasAgency) {
        els.driversEmptyText.textContent = 'Save your agency name in Agency setup to receive drivers.';
      } else {
        els.driversEmptyText.textContent = `Drivers who select ${state.user.agencyName} will appear here.`;
      }
    }

    if (els.driversTableWrap) els.driversTableWrap.hidden = !drivers.length;
    if (!els.driversList) return;
    els.driversList.hidden = !drivers.length;
    const renderKey = JSON.stringify({
      reviewing: state.reviewingKey,
      dialogBusy: state.driverDialogBusy,
      list: drivers.map((driver) => [
        driver.id,
        driver.name,
        driver.email,
        driver.busPlateNumber,
        driver.travelActive,
        driver.agencyApprovalStatus,
        driver.agencyRequestedAt,
        driver.agencyReviewedAt
      ])
    });
    if (renderKey === state.driversRenderKey) return;
    state.driversRenderKey = renderKey;
    const fragment = document.createDocumentFragment();
    drivers.forEach((driver) => fragment.appendChild(buildDriverRow(driver)));
    els.driversList.replaceChildren(fragment);
  }

  async function loadDrivers({ force = false, silent = false } = {}) {
    if (!state.user || state.user.role !== 'admin' || !Backend || state.driversLoading) return;
    if (!force && state.driversLoaded && Date.now() - state.driversFetchedAt < 4000) return;
    state.driversLoading = true;
    renderDrivers();
    try {
      const list = await Backend.getAgencyDrivers();
      if (!state.user || state.user.role !== 'admin') return;
      state.drivers = (Array.isArray(list) ? list : [])
        .map(normalizeDriverRequest)
        .filter((driver) => driver.id);
      state.driversLoaded = true;
      state.driversFetchedAt = Date.now();
      state.driversError = '';
    } catch (error) {
      if (isAuthError(error)) {
        window.location.replace(LOGIN_URL);
        return;
      }
      const message = (error && error.message) || 'Could not load driver requests. Check your connection and try again.';
      state.driversError = message;
      if (!silent && state.driversLoaded) setDriversFeedback('error', message);
    } finally {
      state.driversLoading = false;
      if (state.ready) renderDrivers();
    }
  }

  async function handleDriverReview(driverId, decision) {
    if (!state.user || state.user.role !== 'admin' || state.reviewingKey || !Backend) return;
    const driver = state.drivers.find((item) => item.id === driverId);
    if (!driver) return;
    if (decision !== 'approved' && decision !== 'rejected') return;
    if (!state.user.agencyName) {
      setDriversFeedback('error', 'Save your transportation agency name before reviewing driver requests.');
      return;
    }
    const wasApproved = driver.agencyApprovalStatus === 'approved';
    state.reviewingKey = `${driverId}:${decision}`;
    setDriversFeedback('', '');
    try {
      const updated = await Backend.reviewDriverAgency(driverId, decision);
      if (!state.user || state.user.role !== 'admin') return;
      const merged = normalizeDriverRequest({
        ...driver,
        ...(updated && typeof updated === 'object' ? updated : {}),
        agencyApprovalStatus: decision
      });
      state.drivers = state.drivers.map((item) => (item.id === driverId ? merged : item));
      state.driversFetchedAt = Date.now();
      const name = merged.name || driver.name;
      if (decision === 'approved') {
        setDriversFeedback('success', `Approved ${name}.`);
      } else if (wasApproved) {
        setDriversFeedback('success', `Revoked approval for ${name}.`);
      } else {
        setDriversFeedback('success', `Rejected ${name}.`);
      }
    } catch (error) {
      if (isAuthError(error)) {
        window.location.replace(LOGIN_URL);
        return;
      }
      const message = (error && error.message) || 'Could not update this driver request. Please try again.';
      if (error && error.code === 'DRIVER_NOT_FOUND') loadDrivers({ force: true, silent: true });
      setDriversFeedback('error', message);
    } finally {
      state.reviewingKey = '';
      if (state.ready) renderDrivers();
    }
  }

  function startDriversPolling() {
    if (state.driversPollTimer !== null) return;
    state.driversPollTimer = window.setInterval(() => {
      if (document.hidden || !state.ready || !state.user || state.user.role !== 'admin') return;
      loadDrivers({ silent: true });
      loadAdmins({ silent: true });
    }, 8000);
  }

  function stopDriversPolling() {
    if (state.driversPollTimer === null) return;
    window.clearInterval(state.driversPollTimer);
    state.driversPollTimer = null;
  }

  /* ------------------------------------------------------------------------
     Account profile popup
     ------------------------------------------------------------------------ */

  function setProfileError(message, kind) {
    if (!els.profileError) return;
    els.profileError.textContent = message || '';
    els.profileError.hidden = !message;
    if (message) els.profileError.dataset.kind = kind || 'error';
    else els.profileError.removeAttribute('data-kind');
  }

  function updateProfileBusy() {
    const busy = state.profileSaving || state.profilePasswordBusy;
    if (els.profileSave) {
      els.profileSave.disabled = busy;
      els.profileSave.textContent = state.profileSaving ? 'Saving…' : 'Save changes';
    }
    if (els.profilePasswordToggle) els.profilePasswordToggle.disabled = busy;
    if (els.profilePasswordCancel) els.profilePasswordCancel.disabled = busy;
    if (els.profilePasswordBtn) {
      els.profilePasswordBtn.disabled = busy;
      els.profilePasswordBtn.textContent = state.profilePasswordBusy ? 'Updating…' : 'Update password';
    }
    if (els.profileCancel) els.profileCancel.disabled = busy;
    if (els.profileDialogClose) els.profileDialogClose.disabled = busy;
    if (els.profileNameInput) els.profileNameInput.disabled = busy;
    if (els.profileCurrentPassword) els.profileCurrentPassword.disabled = busy;
    if (els.profileNewPassword) els.profileNewPassword.disabled = busy;
    if (els.profileConfirmPassword) els.profileConfirmPassword.disabled = busy;
  }

  function clearProfilePasswordFields() {
    if (els.profileCurrentPassword) els.profileCurrentPassword.value = '';
    if (els.profileNewPassword) els.profileNewPassword.value = '';
    if (els.profileConfirmPassword) els.profileConfirmPassword.value = '';
  }

  function collapseProfilePassword() {
    if (els.profilePasswordFields) els.profilePasswordFields.hidden = true;
    if (els.profilePasswordToggle) els.profilePasswordToggle.hidden = false;
    clearProfilePasswordFields();
  }

  function expandProfilePassword() {
    if (els.profilePasswordFields) els.profilePasswordFields.hidden = false;
    if (els.profilePasswordToggle) els.profilePasswordToggle.hidden = true;
    setProfileError('');
    window.setTimeout(() => {
      if (els.profileCurrentPassword && !els.profileCurrentPassword.disabled) els.profileCurrentPassword.focus();
    }, 30);
  }

  function openProfileDialog() {
    if (!els.profileDialog || !state.user || state.profileSaving || state.profilePasswordBusy) return;
    const user = state.user;
    if (els.profileNameInput) els.profileNameInput.value = user.name || '';
    collapseProfilePassword();
    setProfileError('');
    renderProfileIdentity();
    updateProfileBusy();
    if (typeof els.profileDialog.showModal === 'function') {
      if (!els.profileDialog.open) els.profileDialog.showModal();
    } else {
      els.profileDialog.setAttribute('open', '');
    }
    window.setTimeout(() => {
      if (els.profileNameInput) els.profileNameInput.focus();
    }, 30);
  }

  function closeProfileDialog() {
    if (!els.profileDialog || state.profileSaving || state.profilePasswordBusy) return;
    if (typeof els.profileDialog.close === 'function' && els.profileDialog.open) {
      els.profileDialog.close();
    } else {
      els.profileDialog.removeAttribute('open');
    }
    collapseProfilePassword();
    setProfileError('');
  }

  async function handleProfileSubmit(event) {
    event.preventDefault();
    if (state.profileSaving || !state.user || !Backend) return;
    const name = normalizeName(els.profileNameInput ? els.profileNameInput.value : '');
    if (name.length < 2 || name.length > 60) {
      setProfileError('Enter your full name (2–60 characters).');
      if (els.profileNameInput) els.profileNameInput.focus();
      return;
    }
    state.profileSaving = true;
    updateProfileBusy();
    setProfileError('');
    try {
      const updated = await Backend.setName(name);
      if (!state.user || state.user.role !== 'admin') return;
      state.user = {
        ...state.user,
        ...(updated && typeof updated === 'object' ? updated : {}),
        name: updated && updated.name ? updated.name : name
      };
      renderAccount();
      renderSummary(state.user);
      renderDrivers();
    } catch (error) {
      if (isAuthError(error)) {
        window.location.replace(LOGIN_URL);
        return;
      }
      setProfileError((error && error.message) || 'Could not update your profile. Please try again.');
      return;
    } finally {
      state.profileSaving = false;
      updateProfileBusy();
    }
    closeProfileDialog();
  }

  async function handleProfilePasswordChange(event) {
    event.preventDefault();
    if (state.profilePasswordBusy || state.profileSaving || !state.user || !Backend) return;
    const currentPassword = els.profileCurrentPassword ? els.profileCurrentPassword.value : '';
    const newPassword = els.profileNewPassword ? els.profileNewPassword.value : '';
    const confirmPassword = els.profileConfirmPassword ? els.profileConfirmPassword.value : '';
    if (!currentPassword) {
      setProfileError('Enter your current password.');
      if (els.profileCurrentPassword) els.profileCurrentPassword.focus();
      return;
    }
    if (!PASSWORD_RE.test(newPassword)) {
      setProfileError(PASSWORD_MESSAGE);
      if (els.profileNewPassword) els.profileNewPassword.focus();
      return;
    }
    if (newPassword !== confirmPassword) {
      setProfileError('New password and confirmation do not match.');
      if (els.profileConfirmPassword) els.profileConfirmPassword.focus();
      return;
    }
    if (newPassword === currentPassword) {
      setProfileError('Choose a new password different from your current one.');
      if (els.profileNewPassword) els.profileNewPassword.focus();
      return;
    }
    state.profilePasswordBusy = true;
    updateProfileBusy();
    setProfileError('');
    try {
      await Backend.changePassword({ currentPassword, newPassword });
      if (!state.user || state.user.role !== 'admin') return;
      collapseProfilePassword();
      setProfileError('Password updated.', 'success');
    } catch (error) {
      if (error && (error.code === 'UNAUTHENTICATED' || error.code === 'RECENT_LOGIN_REQUIRED')) {
        window.location.replace(LOGIN_URL);
        return;
      }
      setProfileError((error && error.message) || 'Could not change your password. Please try again.');
    } finally {
      state.profilePasswordBusy = false;
      updateProfileBusy();
    }
  }

  /* ------------------------------------------------------------------------
     Administrators who joined the agency
     ------------------------------------------------------------------------ */

  const MEMBER_STATUS_ORDER = { pending: 0, approved: 1, rejected: 2, none: 3 };

  function normalizeMember(member) {
    const source = member && typeof member === 'object' ? member : {};
    const normalized = {
      id: String(source.id || '').trim(),
      name: String(source.name || 'Unknown administrator'),
      email: String(source.email || ''),
      isOwner: Boolean(source.isOwner),
      agencyApprovalStatus: normalizeDriverStatus(source.agencyApprovalStatus),
      agencyRequestedAt: Number.isFinite(Number(source.agencyRequestedAt)) && Number(source.agencyRequestedAt) > 0
        ? Number(source.agencyRequestedAt)
        : null,
      agencyReviewedAt: Number.isFinite(Number(source.agencyReviewedAt)) && Number(source.agencyReviewedAt) > 0
        ? Number(source.agencyReviewedAt)
        : null,
      updatedAt: Number(source.updatedAt) || 0
    };
    // Administrators who were already linked before approval tracking existed
    // are treated as approved members.
    if (!normalized.isOwner && normalized.agencyApprovalStatus === 'none') {
      normalized.agencyApprovalStatus = 'approved';
    }
    return normalized;
  }

  function memberStatusLabel(status) {
    if (status === 'approved') return 'Joined';
    if (status === 'pending') return 'Pending';
    if (status === 'rejected') return 'Rejected';
    return 'Member';
  }

  function setMembersFeedback(kind, text) {
    if (text) setDriversFeedback(kind, text);
  }

  function buildMemberRow(member) {
    const status = normalizeDriverStatus(member.agencyApprovalStatus);
    const isSelf = Boolean(state.user) && member.id === state.user.id;
    const row = createElement('tr', 'driver-request');
    row.dataset.memberId = member.id;
    row.dataset.status = status;

    const nameCell = createElement('td', 'driver-cell driver-cell--name');
    const nameText = createElement('strong', 'driver-row-name', member.name || 'Unknown administrator');
    nameText.title = member.name || 'Unknown administrator';
    nameCell.appendChild(nameText);
    if (member.isOwner) {
      nameCell.appendChild(createElement('span', 'admin-owner-badge', 'OWNER'));
    }
    if (isSelf) {
      nameCell.appendChild(createElement('span', 'admin-owner-badge admin-self-badge', 'YOU'));
    }

    const emailCell = createElement('td', 'driver-cell driver-cell--email');
    const emailText = createElement('span', 'driver-row-email', member.email || '—');
    emailText.title = member.email || '';
    emailCell.appendChild(emailText);

    const statusCell = createElement('td', 'driver-cell driver-cell--status');
    const statusBadge = createElement('span', 'admin-member-status', memberStatusLabel(status));
    statusCell.appendChild(statusBadge);
    statusCell.dataset.status = status;

    const joinedCell = createElement('td', 'driver-cell driver-cell--joined');
    const joinedAt = member.agencyReviewedAt || member.agencyRequestedAt;
    joinedCell.appendChild(createElement('span', 'driver-row-email', formatRequestTime(joinedAt)));

    const actionCell = createElement('td', 'driver-cell driver-cell--action');
    const actions = createElement('div', 'driver-request-actions');
    const busy = Boolean(state.memberReviewingKey) || Boolean(state.memberDialogBusy);
    const approvingKey = `${member.id}:approved`;
    const approving = state.memberReviewingKey === approvingKey;
    const decliningKey = `${member.id}:rejected`;
    const declining = state.memberReviewingKey === decliningKey;

    if (member.isOwner) {
      actions.appendChild(createElement('span', 'driver-empty-value', '—'));
    } else {
      // Every administrator shares the same actions; pending members also
      // get the approval controls until they are approved. The signed-in
      // account's own row stays visible but its actions are disabled.
      const locked = isSelf || Boolean(state.memberDialogBusy);
      if (status === 'pending') {
        const approveBtn = createElement(
          'button',
          `admin-review-btn is-approve${approving ? ' is-loading' : ''}`,
          approving ? 'APPROVING…' : 'APPROVED'
        );
        approveBtn.type = 'button';
        approveBtn.dataset.memberAction = 'approved';
        approveBtn.dataset.memberId = member.id;
        approveBtn.disabled = busy || locked;
        approveBtn.setAttribute('aria-label', `Approve ${member.name}`);

        const declineBtn = createElement(
          'button',
          `admin-review-btn is-delete${declining ? ' is-loading' : ''}`,
          declining ? 'DECLINING…' : 'DECLINE'
        );
        declineBtn.type = 'button';
        declineBtn.dataset.memberAction = 'rejected';
        declineBtn.dataset.memberId = member.id;
        declineBtn.disabled = busy || locked;
        declineBtn.setAttribute('aria-label', `Decline ${member.name}`);

        actions.append(approveBtn, declineBtn);
      }

      const editBtn = createElement('button', 'admin-review-btn is-edit', 'EDIT');
      editBtn.type = 'button';
      editBtn.dataset.memberAction = 'edit';
      editBtn.dataset.memberId = member.id;
      editBtn.disabled = busy || locked;
      editBtn.setAttribute('aria-label', `Edit ${member.name}`);

      const deleteBtn = createElement('button', 'admin-review-btn is-delete', 'DELETE');
      deleteBtn.type = 'button';
      deleteBtn.dataset.memberAction = 'delete';
      deleteBtn.dataset.memberId = member.id;
      deleteBtn.disabled = busy || locked;
      deleteBtn.setAttribute('aria-label', `Remove ${member.name}`);

      actions.append(editBtn, deleteBtn);
    }

    actionCell.appendChild(actions);
    row.append(nameCell, emailCell, statusCell, joinedCell, actionCell);
    return row;
  }

  function renderAgencyCounts() {
    const approvedAdmins = state.admins.filter((member) => normalizeDriverStatus(member.agencyApprovalStatus) === 'approved').length;
    const approvedDrivers = state.drivers.filter((driver) => normalizeDriverStatus(driver.agencyApprovalStatus) === 'approved').length;
    if (els.agencyAdminCount) els.agencyAdminCount.textContent = String(approvedAdmins);
    if (els.agencyDriverCount) els.agencyDriverCount.textContent = String(approvedDrivers);
  }

  function renderAccountMembers() {
    renderAgencyCounts();
    const members = state.admins.slice().sort((a, b) => {
      const byStatus = (MEMBER_STATUS_ORDER[normalizeDriverStatus(a.agencyApprovalStatus)] || 9)
        - (MEMBER_STATUS_ORDER[normalizeDriverStatus(b.agencyApprovalStatus)] || 9);
      if (byStatus !== 0) return byStatus;
      const aJoined = a.agencyReviewedAt || a.agencyRequestedAt || 0;
      const bJoined = b.agencyReviewedAt || b.agencyRequestedAt || 0;
      return bJoined - aJoined;
    });
    const hasAgency = Boolean(state.user && state.user.agencyName);

    if (els.accountMembersSubtitle) {
      els.accountMembersSubtitle.textContent = hasAgency
        ? `Administrator accounts linked to ${state.user.agencyName}.`
        : 'Administrator accounts linked to your agency.';
    }

    if (els.accountMembersRefresh) {
      els.accountMembersRefresh.disabled = state.adminsLoading;
      els.accountMembersRefresh.classList.toggle('is-spinning', state.adminsLoading);
    }

    const showEmpty = !state.adminsLoading && state.adminsLoaded && !members.length;
    if (els.accountMembersEmpty) els.accountMembersEmpty.hidden = !showEmpty;
    if (els.accountMembersTableWrap) els.accountMembersTableWrap.hidden = !members.length;
    if (!els.accountMembersList) return;

    const renderKey = JSON.stringify({
      reviewing: state.memberReviewingKey,
      dialogBusy: state.memberDialogBusy,
      list: members.map((member) => [
        member.id,
        member.name,
        member.email,
        member.isOwner,
        member.agencyApprovalStatus,
        member.agencyReviewedAt,
        member.agencyRequestedAt
      ])
    });
    if (renderKey === state.adminsRenderKey) return;
    state.adminsRenderKey = renderKey;
    const fragment = document.createDocumentFragment();
    members.forEach((member) => fragment.appendChild(buildMemberRow(member)));
    els.accountMembersList.replaceChildren(fragment);
  }

  async function loadAdmins({ force = false, silent = false } = {}) {
    if (!state.user || state.user.role !== 'admin' || !Backend || state.adminsLoading) return;
    if (!force && state.adminsLoaded && Date.now() - state.adminsFetchedAt < 4000) return;
    state.adminsLoading = true;
    renderAccountMembers();
    try {
      const list = await Backend.getAgencyAdmins();
      if (!state.user || state.user.role !== 'admin') return;
      state.admins = (Array.isArray(list) ? list : [])
        .map(normalizeMember)
        .filter((member) => member.id);
      state.adminsLoaded = true;
      state.adminsFetchedAt = Date.now();
      state.adminsError = '';
    } catch (error) {
      if (isAuthError(error)) {
        window.location.replace(LOGIN_URL);
        return;
      }
      state.adminsError = (error && error.message) || 'Could not load agency members.';
      if (!silent && state.adminsLoaded) setMembersFeedback('error', state.adminsError);
    } finally {
      state.adminsLoading = false;
      if (state.ready) renderAccountMembers();
    }
  }

  async function handleMemberReview(memberId, decision) {
    if (!state.user || state.user.role !== 'admin' || state.memberReviewingKey || !Backend) return;
    const member = state.admins.find((item) => item.id === memberId);
    if (!member) return;
    if (decision !== 'approved' && decision !== 'rejected') return;
    state.memberReviewingKey = `${memberId}:${decision}`;
    renderAccountMembers();
    try {
      const updated = await Backend.reviewAgencyAdmin(memberId, decision);
      if (!state.user || state.user.role !== 'admin') return;
      if (decision === 'approved') {
        const merged = normalizeMember({
          ...member,
          ...(updated && typeof updated === 'object' ? updated : {}),
          agencyApprovalStatus: 'approved'
        });
        state.admins = state.admins.map((item) => (item.id === memberId ? merged : item));
        setMembersFeedback('success', `Approved ${merged.name}.`);
      } else {
        // Declined members leave the agency and disappear from the list.
        state.admins = state.admins.filter((item) => item.id !== memberId);
        setMembersFeedback('success', `Declined ${member.name}.`);
      }
      state.adminsFetchedAt = Date.now();
    } catch (error) {
      if (isAuthError(error)) {
        window.location.replace(LOGIN_URL);
        return;
      }
      if (error && error.code === 'MEMBER_NOT_FOUND') loadAdmins({ force: true, silent: true });
      setMembersFeedback('error', (error && error.message) || 'Could not update this administrator. Please try again.');
    } finally {
      state.memberReviewingKey = '';
      if (state.ready) renderAccountMembers();
    }
  }

  function setMemberDialogError(message) {
    if (!els.memberDialogError) return;
    els.memberDialogError.textContent = message || '';
    els.memberDialogError.hidden = !message;
  }

  function updateMemberDialogBusy() {
    const busy = state.memberDialogBusy;
    const mode = state.memberDialogMode;
    if (els.memberDialogSave) {
      els.memberDialogSave.disabled = busy;
      els.memberDialogSave.textContent = busy && mode === 'edit' ? 'Saving…' : 'Save changes';
    }
    if (els.memberDialogDelete) {
      els.memberDialogDelete.disabled = busy;
      els.memberDialogDelete.textContent = busy && mode === 'delete' ? 'REMOVING…' : 'DELETE';
    }
    if (els.memberDialogCancel) els.memberDialogCancel.disabled = busy;
    if (els.memberDialogClose) els.memberDialogClose.disabled = busy;
    if (els.memberEditName) els.memberEditName.disabled = busy;
  }

  function closeMemberDialog() {
    if (!els.memberDialog || state.memberDialogBusy) return;
    if (typeof els.memberDialog.close === 'function' && els.memberDialog.open) {
      els.memberDialog.close();
    } else {
      els.memberDialog.removeAttribute('open');
    }
    state.memberDialogMode = '';
    state.memberDialogMemberId = '';
    setMemberDialogError('');
  }

  function openMemberDialog(mode, memberId) {
    if (!els.memberDialog || state.memberDialogBusy) return;
    const member = state.admins.find((item) => item.id === memberId);
    if (!member || member.isOwner) return;
    const editing = mode === 'edit';
    state.memberDialogMode = editing ? 'edit' : 'delete';
    state.memberDialogMemberId = member.id;
    state.memberDialogBusy = false;
    setMemberDialogError('');
    if (els.memberDialogKicker) els.memberDialogKicker.textContent = editing ? 'Edit administrator' : 'Remove administrator';
    if (els.memberDialogTitle) els.memberDialogTitle.textContent = editing ? 'Edit administrator' : 'Remove administrator';
    if (els.memberEditFields) els.memberEditFields.hidden = !editing;
    if (els.memberDeleteCopy) els.memberDeleteCopy.hidden = editing;
    if (els.memberDialogSave) els.memberDialogSave.hidden = !editing;
    if (els.memberDialogDelete) els.memberDialogDelete.hidden = editing;
    if (els.memberDeleteName) els.memberDeleteName.textContent = member.name || 'this administrator';
    if (els.memberEditName) els.memberEditName.value = member.name || '';
    if (els.memberEditEmail) els.memberEditEmail.textContent = member.email || 'No email on file';
    updateMemberDialogBusy();
    if (typeof els.memberDialog.showModal === 'function') {
      if (!els.memberDialog.open) els.memberDialog.showModal();
    } else {
      els.memberDialog.setAttribute('open', '');
    }
    if (editing && els.memberEditName) window.setTimeout(() => els.memberEditName.focus(), 30);
  }

  async function handleMemberEditSubmit(event) {
    event.preventDefault();
    if (state.memberDialogBusy || state.memberDialogMode !== 'edit' || !Backend) return;
    const memberId = state.memberDialogMemberId;
    const member = state.admins.find((item) => item.id === memberId);
    if (!member) return;
    const name = normalizeName(els.memberEditName ? els.memberEditName.value : '');
    if (name.length < 2 || name.length > 60) {
      setMemberDialogError('Enter an administrator name (2–60 characters).');
      if (els.memberEditName) els.memberEditName.focus();
      return;
    }
    state.memberDialogBusy = true;
    updateMemberDialogBusy();
    setMemberDialogError('');
    let updatedName = '';
    try {
      const updated = await Backend.updateAgencyAdmin(memberId, { name });
      if (!state.user || state.user.role !== 'admin') return;
      const merged = normalizeMember({
        ...member,
        ...(updated && typeof updated === 'object' ? updated : {}),
        name: updated && updated.name ? updated.name : name
      });
      state.admins = state.admins.map((item) => (item.id === memberId ? merged : item));
      state.adminsFetchedAt = Date.now();
      updatedName = merged.name;
    } catch (error) {
      if (isAuthError(error)) {
        window.location.replace(LOGIN_URL);
        return;
      }
      setMemberDialogError((error && error.message) || 'Could not update this administrator. Please try again.');
      return;
    } finally {
      state.memberDialogBusy = false;
      updateMemberDialogBusy();
      if (state.ready) renderAccountMembers();
    }
    closeMemberDialog();
    setMembersFeedback('success', `Updated ${updatedName}.`);
  }

  async function handleMemberDeleteConfirm() {
    if (state.memberDialogBusy || state.memberDialogMode !== 'delete' || !Backend) return;
    const memberId = state.memberDialogMemberId;
    const member = state.admins.find((item) => item.id === memberId);
    if (!member) return;
    const removedName = member.name || 'Administrator';
    state.memberDialogBusy = true;
    updateMemberDialogBusy();
    setMemberDialogError('');
    try {
      await Backend.deleteAgencyAdmin(memberId);
      if (!state.user || state.user.role !== 'admin') return;
      state.admins = state.admins.filter((item) => item.id !== memberId);
      state.adminsFetchedAt = Date.now();
    } catch (error) {
      if (isAuthError(error)) {
        window.location.replace(LOGIN_URL);
        return;
      }
      if (error && error.code === 'MEMBER_NOT_FOUND') loadAdmins({ force: true, silent: true });
      setMemberDialogError((error && error.message) || 'Could not remove this administrator. Please try again.');
      return;
    } finally {
      state.memberDialogBusy = false;
      updateMemberDialogBusy();
      if (state.ready) renderAccountMembers();
    }
    closeMemberDialog();
    setMembersFeedback('success', `Removed ${removedName} from your agency.`);
  }

  /* ------------------------------------------------------------------------
     Agency edit toggle
     ------------------------------------------------------------------------ */

  function resetAgencyEditForm() {
    state.logo = state.savedLogo;
    if (els.nameInput) els.nameInput.value = state.savedName;
    setNameError('');
    setLogoError('');
    hideTopError();
    renderDraftLogo();
    setSaveStatus('', '');
  }

  function openAgencyEdit() {
    if (!els.agencyEditPanel) return;
    resetAgencyEditForm();
    els.agencyEditPanel.hidden = false;
    if (els.agencyEditBtn) {
      els.agencyEditBtn.hidden = true;
      els.agencyEditBtn.setAttribute('aria-expanded', 'true');
    }
    window.setTimeout(() => {
      if (els.nameInput && !els.nameInput.disabled) els.nameInput.focus();
    }, 30);
  }

  function collapseAgencyEdit() {
    if (!els.agencyEditPanel) return;
    els.agencyEditPanel.hidden = true;
    if (els.agencyEditBtn) {
      els.agencyEditBtn.hidden = false;
      els.agencyEditBtn.setAttribute('aria-expanded', 'false');
    }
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
      renderDrivers();
      collapseAgencyEdit();
      loadDrivers({ force: true, silent: true });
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

  function hasSection(id) {
    return Boolean(id) && els.sections.some((section) => (section.id || section.dataset.adminSection) === id);
  }

  function setActiveSection(id) {
    const target = hasSection(id) ? id : 'agency-setup';
    state.activeSection = target;
    els.sections.forEach((section) => {
      const active = section.dataset.adminSection === target;
      section.hidden = !active;
      section.classList.toggle('is-active', active);
    });
    let title = '';
    const section = els.sections.find((item) => item.id === target);
    if (section) title = section.dataset.navTitle || '';
    els.navLinks.forEach((link) => {
      const active = link.dataset.navLink === target;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
    if (els.breadcrumb && title) els.breadcrumb.textContent = title;
  }

  window.addEventListener('resize', () => {
    if (state.navOpen && !window.matchMedia('(max-width: 960px)').matches) setNavOpen(false, false);
  });

  window.addEventListener('hashchange', () => {
    if (!state.ready) return;
    const id = window.location.hash ? window.location.hash.slice(1) : '';
    if (hasSection(id) && id !== state.activeSection) setActiveSection(id);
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
  // In-page links switch the visible dashboard tab instead of scrolling
  // through stacked sections.
  document.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener('click', (event) => {
      const id = (link.getAttribute('href') || '').slice(1);
      if (!hasSection(id)) return;
      event.preventDefault();
      setActiveSection(id);
      if (state.navOpen) setNavOpen(false, false);
      try {
        window.history.replaceState(null, '', `#${id}`);
      } catch (error) {
        // History API can be restricted in sandboxed previews; harmless.
      }
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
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
    stopDriversPolling();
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

  if (els.agencyEditBtn) {
    els.agencyEditBtn.addEventListener('click', openAgencyEdit);
  }
  if (els.agencyEditCancel) {
    els.agencyEditCancel.addEventListener('click', () => {
      resetAgencyEditForm();
      collapseAgencyEdit();
    });
  }

  if (els.driversRefresh) {
    els.driversRefresh.addEventListener('click', () => {
      loadDrivers({ force: true });
    });
  }

  if (els.driversList) {
    els.driversList.addEventListener('click', (event) => {
      const button = event.target.closest('[data-driver-action]');
      if (!button || button.disabled) return;
      const action = button.dataset.driverAction;
      if (action === 'approved') {
        handleDriverReview(button.dataset.driverId, 'approved');
      } else if (action === 'edit' || action === 'delete') {
        openDriverDialog(action, button.dataset.driverId);
      }
    });
  }

  if (els.driverEditForm) {
    els.driverEditForm.addEventListener('submit', handleDriverEditSubmit);
  }
  if (els.driverDialogDelete) {
    els.driverDialogDelete.addEventListener('click', handleDriverDeleteConfirm);
  }
  if (els.driverDialogCancel) {
    els.driverDialogCancel.addEventListener('click', closeDriverDialog);
  }
  if (els.driverDialogClose) {
    els.driverDialogClose.addEventListener('click', closeDriverDialog);
  }
  if (els.driverDialog) {
    els.driverDialog.addEventListener('cancel', (event) => {
      if (state.driverDialogBusy) event.preventDefault();
    });
    els.driverDialog.addEventListener('close', () => {
      if (state.driverDialogBusy) return;
      state.driverDialogMode = '';
      state.driverDialogDriverId = '';
      setDriverDialogError('');
    });
    els.driverDialog.addEventListener('click', (event) => {
      if (event.target === els.driverDialog) closeDriverDialog();
    });
  }

  if (els.avatar) {
    els.avatar.addEventListener('click', openProfileDialog);
  }
  if (els.profileForm) {
    els.profileForm.addEventListener('submit', handleProfileSubmit);
  }
  if (els.profilePasswordForm) {
    els.profilePasswordForm.addEventListener('submit', handleProfilePasswordChange);
  }
  if (els.profilePasswordToggle) {
    els.profilePasswordToggle.addEventListener('click', expandProfilePassword);
  }
  if (els.profilePasswordCancel) {
    els.profilePasswordCancel.addEventListener('click', () => {
      collapseProfilePassword();
      setProfileError('');
    });
  }
  if (els.profileCancel) {
    els.profileCancel.addEventListener('click', closeProfileDialog);
  }
  if (els.profileDialogClose) {
    els.profileDialogClose.addEventListener('click', closeProfileDialog);
  }
  if (els.profileDialog) {
    els.profileDialog.addEventListener('cancel', (event) => {
      if (state.profileSaving) event.preventDefault();
    });
    els.profileDialog.addEventListener('close', () => {
      if (state.profileSaving) return;
      setProfileError('');
    });
    els.profileDialog.addEventListener('click', (event) => {
      if (event.target === els.profileDialog) closeProfileDialog();
    });
  }

  if (els.accountMembersRefresh) {
    els.accountMembersRefresh.addEventListener('click', () => {
      loadAdmins({ force: true });
    });
  }

  if (els.accountMembersList) {
    els.accountMembersList.addEventListener('click', (event) => {
      const button = event.target.closest('[data-member-action]');
      if (!button || button.disabled) return;
      const action = button.dataset.memberAction;
      if (action === 'approved') {
        handleMemberReview(button.dataset.memberId, 'approved');
      } else if (action === 'rejected') {
        handleMemberReview(button.dataset.memberId, 'rejected');
      } else if (action === 'edit' || action === 'delete') {
        openMemberDialog(action, button.dataset.memberId);
      }
    });
  }

  if (els.memberForm) {
    els.memberForm.addEventListener('submit', handleMemberEditSubmit);
  }
  if (els.memberDialogDelete) {
    els.memberDialogDelete.addEventListener('click', handleMemberDeleteConfirm);
  }
  if (els.memberDialogCancel) {
    els.memberDialogCancel.addEventListener('click', closeMemberDialog);
  }
  if (els.memberDialogClose) {
    els.memberDialogClose.addEventListener('click', closeMemberDialog);
  }
  if (els.memberDialog) {
    els.memberDialog.addEventListener('cancel', (event) => {
      if (state.memberDialogBusy) event.preventDefault();
    });
    els.memberDialog.addEventListener('close', () => {
      if (state.memberDialogBusy) return;
      state.memberDialogMode = '';
      state.memberDialogMemberId = '';
      setMemberDialogError('');
    });
    els.memberDialog.addEventListener('click', (event) => {
      if (event.target === els.memberDialog) closeMemberDialog();
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !state.ready || !state.user || state.user.role !== 'admin') return;
    loadDrivers({ silent: true });
    loadAdmins({ silent: true });
  });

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
    renderDrivers();
    const initialHash = window.location.hash ? window.location.hash.slice(1) : '';
    setActiveSection(hasSection(initialHash) ? initialHash : 'agency-setup');
    if (els.loading) els.loading.hidden = true;
    if (els.dashboard) els.dashboard.hidden = false;
    document.body.dataset.role = 'admin';

    loadDrivers({ force: true, silent: true });
    loadAdmins({ force: true, silent: true });
    startDriversPolling();

    const params = new URLSearchParams(window.location.search);
    const hasWelcome = params.has('welcome');
    if (hasWelcome) {
      stripWelcomeParam();
      if (!user.agencyName) {
        showWelcome('Welcome! Set your transportation agency name and logo.');
      }
    }
  }

  // Debug / integration handle (mirrors window.__WM_DEBUG__ from app.js).
  window.WaypointAdmin = {
    getUser: () => (state.user ? { ...state.user } : null),
    getDrivers: () => state.drivers.map((driver) => ({ ...driver })),
    refreshDrivers: () => loadDrivers({ force: true, silent: true }),
    isDirty,
    getDraft: () => ({
      agencyName: normalizeName(els.nameInput ? els.nameInput.value : ''),
      logo: state.logo || null
    })
  };

  boot();
})();
