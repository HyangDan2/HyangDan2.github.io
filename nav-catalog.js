/* HD2Lab shared navigation catalog sync.
 *
 * One file, served from https://hyangdan2.github.io/nav-catalog.js, keeps the
 * Apps and Play menus of all six hubs (Web-HQ, ApplicationHub, GameHub,
 * TechnicalHub, HD2's Diary, InformationHub) in step with the source catalogs:
 *
 *   Apps -> https://hyangdan2.github.io/ApplicationHub/data/apps.json
 *   Play -> https://hyangdan2.github.io/GameHub/data/games.json
 *
 * Every hub already ships a complete static menu; this script only replaces
 * those links once the catalogs have loaded, so a failed fetch, an offline
 * visit, or a blocked request leaves the built markup exactly as it is.
 *
 * Targets (identical class contract in all six hubs):
 *   desktop  [data-nav-group="apps"] .nav-dropdown-panel a.nav-dropdown-link
 *            [data-nav-group="play"] .nav-dropdown-panel a.nav-dropdown-link
 *   drawer   [data-drawer-group="apps"] .drawer-sub-inner|.drawer-sub a.drawer-subitem
 *            [data-drawer-group="play"] .drawer-sub-inner|.drawer-sub a.drawer-subitem
 *   counts   [data-nav-catalog-count="apps"|"play"] (only where a page shows one)
 *
 * Rules: published apps only, ordered by sortOrder then id (ApplicationHub's
 * sortApps), and every game that is not a draft, ordered the same way
 * (GameHub's visibleGames). A link whose destination is the page you are on
 * gets .is-current + aria-current="page" (the styles every hub already has).
 *
 * Caching: sessionStorage 'hd2lab_nav_catalog_v1', five minutes, shared by all
 * hubs because they live on one origin.
 *
 * Hosts: the hubs live side by side in one folder, on hyangdan2.github.io/ and
 * on any copy of it. That folder is where this file was loaded from, so nothing
 * here depends on the host. The catalogs keep the public github.io addresses;
 * the menus show the same page in the folder this file came from.
 *
 * Local previews and CI keep their built markup: the script returns early on
 * localhost unless the page is opened with ?navcatalog=force
 * (or #navcatalog=force).
 */
(function () {
  'use strict';

  var PUBLIC_ROOT = 'https://hyangdan2.github.io/';
  var ROOT = new URL('./', document.currentScript.src).href;
  var APPS_URL = ROOT + 'ApplicationHub/data/apps.json';
  var GAMES_URL = ROOT + 'GameHub/data/games.json';
  var CACHE_KEY = 'hd2lab_nav_catalog_v1';
  var CACHE_TTL = 5 * 60 * 1000;
  var FETCH_TIMEOUT = 6000;

  var forced = /[?&#]navcatalog=force(?:&|$)/.test(window.location.search + window.location.hash);
  if (!forced && /^(localhost|127\.0\.0\.1|\[::1\]|)$/.test(window.location.hostname)) return;

  function readCache() {
    try {
      var raw = window.sessionStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var saved = JSON.parse(raw);
      if (!saved || typeof saved.at !== 'number') return null;
      if (Date.now() - saved.at > CACHE_TTL) return null;
      if (!Array.isArray(saved.apps) || !Array.isArray(saved.play)) return null;
      return saved;
    } catch (error) {
      return null;
    }
  }

  function writeCache(apps, play) {
    try {
      window.sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), apps: apps, play: play }));
    } catch (error) {
      /* Private mode or a full quota: the menu still renders, just uncached. */
    }
  }

  function sortByOrder(list) {
    return list.slice().sort(function (a, b) {
      var order = (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0);
      if (order) return order;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
  }

  function toLinks(list, hrefKey) {
    return list
      .filter(function (item) {
        return item && typeof item.title === 'string' && item.title.trim() && typeof item[hrefKey] === 'string' && item[hrefKey];
      })
      .map(function (item) {
        return { label: item.title.trim(), href: item[hrefKey].replace(PUBLIC_ROOT, ROOT) };
      });
  }

  function fetchJson(url) {
    var options = { credentials: 'omit', cache: 'no-cache' };
    if (typeof window.AbortController === 'function') {
      var controller = new window.AbortController();
      options.signal = controller.signal;
      window.setTimeout(function () {
        controller.abort();
      }, FETCH_TIMEOUT);
    }
    return window.fetch(url, options).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + url);
      return response.json();
    });
  }

  function normalizePath(path) {
    return String(path || '/').replace(/index\.html$/, '').replace(/\/+$/, '') || '/';
  }

  function pagePath() {
    return normalizePath(window.location.pathname);
  }

  function markCurrent(anchor) {
    var href;
    try {
      href = new URL(anchor.getAttribute('href'), window.location.href);
    } catch (error) {
      return;
    }
    if (href.origin !== window.location.origin) return;
    if (normalizePath(href.pathname) !== pagePath()) return;
    anchor.classList.add('is-current');
    anchor.setAttribute('aria-current', 'page');
  }

  function replaceLinks(container, links, linkClass, templateSelector) {
    var existing = container.querySelectorAll('a.' + linkClass);
    var template = container.querySelector(templateSelector);
    for (var i = 0; i < existing.length; i += 1) existing[i].parentNode.removeChild(existing[i]);

    var fragment = document.createDocumentFragment();
    links.forEach(function (link) {
      var anchor = template ? template.cloneNode(false) : document.createElement('a');
      anchor.className = linkClass;
      anchor.setAttribute('href', link.href);
      anchor.textContent = link.label;
      anchor.removeAttribute('aria-current');
      markCurrent(anchor);
      fragment.appendChild(anchor);
    });
    container.appendChild(fragment);
  }

  function renderGroup(groupKey, links) {
    var scrolls = links.length > 5;

    var panels = document.querySelectorAll('[data-nav-group="' + groupKey + '"] .nav-dropdown-panel');
    for (var i = 0; i < panels.length; i += 1) {
      replaceLinks(panels[i], links, 'nav-dropdown-link', 'a.nav-dropdown-link');
      panels[i].classList.toggle('is-scroll', scrolls);
    }

    var groups = document.querySelectorAll('[data-drawer-group="' + groupKey + '"]');
    for (var j = 0; j < groups.length; j += 1) {
      var group = groups[j];
      var inner = group.querySelector('.drawer-sub-inner');
      var list = inner || group.querySelector('.drawer-sub');
      if (!list) continue;
      replaceLinks(list, links, 'drawer-subitem', 'a.drawer-subitem');
      var sub = group.querySelector('.drawer-sub');
      if (sub) sub.classList.toggle('is-scroll', scrolls);
    }

    var counters = document.querySelectorAll('[data-nav-catalog-count="' + groupKey + '"]');
    for (var k = 0; k < counters.length; k += 1) counters[k].textContent = String(links.length);
  }

  function hasTargets() {
    return !!(document.querySelector('[data-nav-group="apps"]') ||
      document.querySelector('[data-nav-group="play"]') ||
      document.querySelector('[data-drawer-group="apps"]') ||
      document.querySelector('[data-drawer-group="play"]'));
  }

  function apply(apps, play) {
    if (apps) renderGroup('apps', apps);
    if (play) renderGroup('play', play);
  }

  function run() {
    if (!hasTargets()) return;

    var cached = readCache();
    if (cached) {
      apply(cached.apps, cached.play);
      return;
    }

    var appsRequest = fetchJson(APPS_URL).then(function (data) {
      if (!data || !Array.isArray(data.apps)) throw new Error('Unexpected apps catalog');
      return toLinks(sortByOrder(data.apps.filter(function (app) { return app && app.status === 'published'; })), 'launchUrl');
    });

    var playRequest = fetchJson(GAMES_URL).then(function (data) {
      if (!data || !Array.isArray(data.games)) throw new Error('Unexpected games catalog');
      return toLinks(sortByOrder(data.games.filter(function (game) { return game && game.status !== 'draft'; })), 'playUrl');
    });

    Promise.allSettled([appsRequest, playRequest]).then(function (results) {
      var apps = results[0].status === 'fulfilled' && results[0].value.length ? results[0].value : null;
      var play = results[1].status === 'fulfilled' && results[1].value.length ? results[1].value : null;
      if (!apps && !play) return;
      apply(apps, play);
      if (apps && play) writeCache(apps, play);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
})();
