/* ==========================================================================
   Waypoint Maps — PWA support
   Registers the service worker and wires up the optional "Install app" button.
   ========================================================================== */

(() => {
  'use strict';

  let deferredPrompt = null;

  function installButtons() {
    return document.querySelectorAll('[data-pwa-install]');
  }

  function setInstallVisible(visible) {
    installButtons().forEach((button) => {
      button.hidden = !visible;
    });
  }

  function markStandalone() {
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) {
        document.documentElement.classList.add('pwa-standalone');
      }
    } catch (error) {
      // matchMedia is optional.
    }
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    setInstallVisible(true);
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    setInstallVisible(false);
    document.documentElement.classList.add('pwa-installed');
  });

  document.addEventListener('click', async (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-pwa-install]') : null;
    if (!target || !deferredPrompt) return;
    const promptEvent = deferredPrompt;
    deferredPrompt = null;
    setInstallVisible(false);
    try {
      promptEvent.prompt();
      await promptEvent.userChoice;
    } catch (error) {
      // The browser dismissed the install prompt.
    }
  });

  markStandalone();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js', { scope: './' }).catch((error) => {
        console.warn('[waypoint] Service worker registration failed:', error && error.message);
      });
    });
  }
})();
