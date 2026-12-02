/* HD2Lab · Web-HQ v3 — Latest Updates drawer controller
 *
 * The landing page has no scroll, so the "Recently built." block lives in a
 * right-hand drawer opened from a floating button above the share disc. The
 * markup inside the drawer is the production `.updates` section, so the
 * existing latest-updates.js fills it unchanged (snapshot + live refresh).
 *
 * This file only handles: open/close (button, scrim, Esc), focus, and the
 * commit count on the floating button. The footer's visit pill stays the
 * business of visit-badge.js.
 */
(() => {
    'use strict';

    const fab = document.getElementById('updates-toggle');
    const drawer = document.getElementById('updates-drawer');
    const scrim = document.getElementById('updates-scrim');
    if (!fab || !drawer || !scrim) return;

    const closeButton = drawer.querySelector('.ud-close');
    const count = fab.querySelector('[data-updates-count]');
    let lastFocus = null;
    let closeTimer = null;

    const focusables = () => Array.from(
        drawer.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])')
    ).filter((node) => node.offsetParent !== null);

    const open = () => {
        window.clearTimeout(closeTimer);
        lastFocus = document.activeElement;
        scrim.hidden = false;
        drawer.setAttribute('aria-hidden', 'false');
        drawer.removeAttribute('inert');
        fab.setAttribute('aria-expanded', 'true');
        requestAnimationFrame(() => {
            scrim.classList.add('is-open');
            drawer.classList.add('is-open');
        });
        drawer.scrollTop = 0;
        if (closeButton) closeButton.focus({ preventScroll: true });
    };

    const close = () => {
        drawer.classList.remove('is-open');
        scrim.classList.remove('is-open');
        drawer.setAttribute('aria-hidden', 'true');
        fab.setAttribute('aria-expanded', 'false');
        closeTimer = window.setTimeout(() => {
            if (!drawer.classList.contains('is-open')) {
                scrim.hidden = true;
                drawer.setAttribute('inert', '');
            }
        }, 360);
        if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus({ preventScroll: true });
        fab.focus({ preventScroll: true });
    };

    fab.addEventListener('click', () => {
        if (drawer.classList.contains('is-open')) close();
        else open();
    });
    if (closeButton) closeButton.addEventListener('click', close);
    scrim.addEventListener('click', close);

    document.addEventListener('keydown', (event) => {
        if (!drawer.classList.contains('is-open')) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            close();
            return;
        }
        if (event.key !== 'Tab') return;
        const items = focusables();
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    });

    /* the number on the floating button mirrors the drawer's commit total */
    const totalNode = drawer.querySelector('[data-update-total]');
    const paintCount = () => {
        if (!count || !totalNode) return;
        const text = (totalNode.textContent || '').trim();
        if (!/^[\d,]+$/.test(text)) return;
        count.textContent = text;
        count.hidden = false;
    };
    if (totalNode) {
        new MutationObserver(paintCount).observe(totalNode, { childList: true, characterData: true, subtree: true });
        window.setTimeout(paintCount, 600);
        window.setTimeout(paintCount, 2000);
    }
})();
