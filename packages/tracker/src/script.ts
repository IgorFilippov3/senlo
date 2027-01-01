// SPDX-FileCopyrightText: 2026 Igor Filippov <https://github.com/IgorFilippov3>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The body of `s.js`, the website tracking script (IHO-85, step 4.5), as
 * the host serves it. Plain ES2017 in a string rather than compiled code:
 * it goes out to every browser as is, with no build step and no helper a
 * bundler might inject. It is a function of `(window, document)` so the
 * tests can run it against a fake page; `TRACKER_SCRIPT` calls it with the
 * real ones.
 *
 * What it does on a page:
 * - reads its settings from its own tag: `data-key` (the site key) and
 *   `data-consent="required"`; it posts to `/api/collect` on the host that
 *   served it;
 * - sends one request per page load with only the key, so the install
 *   screen can say "script found", even when nobody is recognised;
 * - recognises the visitor by a link token in the address (`_snl`, taken out
 *   of the address bar at once), by `identify(email, token)`, or by the
 *   visitor token it keeps in localStorage; only then does it send paths;
 * - records a view on load and on every SPA navigation (`pushState`,
 *   `replaceState`, `popstate`), and sends them in small batches, the rest
 *   with `sendBeacon` when the page is hidden;
 * - with `data-consent="required"` does nothing at all, not even the key-only
 *   request, and keeps nothing until the site calls `senlo.consent()`.
 *
 * Calls made before it loads are queued on `window.senlo` as arrays
 * (`senlo.push(["identify", email, token])`); after it loads, `senlo.push`
 * keeps working and `senlo.identify(...)`, `senlo.consent()`, `senlo.reset()`
 * are there too.
 */
export const TRACKER_FUNCTION = `function (w, d) {
  var queued = w.senlo;
  if (queued && queued.loaded) return;

  var tag = d.currentScript;
  var key = tag && tag.getAttribute("data-key");
  if (!key || !tag.src) return;
  var endpoint;
  try {
    endpoint = new URL(tag.src).origin + "/api/collect";
  } catch (e) {
    return;
  }
  var STORE = "senlo_visitor";
  var LINK = "_snl";
  var consent = tag.getAttribute("data-consent") !== "required";
  var visitor = null;
  var link = null;
  var identity = null;
  var views = [];
  var pinged = false;
  var timer = null;
  var sending = false;
  var lastPath = null;
  var lastAt = 0;

  function load() {
    try { return w.localStorage.getItem(STORE); } catch (e) { return null; }
  }
  function keep(value) {
    try {
      if (value) w.localStorage.setItem(STORE, value);
      else w.localStorage.removeItem(STORE);
    } catch (e) {}
  }
  function known() {
    return !!(visitor || link || identity);
  }
  function payload(batch) {
    var body = { key: key };
    if (visitor) body.visitor = visitor;
    if (link) body.link = link;
    if (identity) body.identify = identity;
    if (batch.length) body.views = batch;
    return JSON.stringify(body);
  }

  // The link token from a Senlo email: remembered, and taken out of the address bar.
  try {
    var here = new URL(w.location.href);
    var token = here.searchParams.get(LINK);
    if (token) {
      link = token;
      here.searchParams.delete(LINK);
      w.history.replaceState(w.history.state, "", here.pathname + here.search + here.hash);
    }
  } catch (e) {}

  function send() {
    timer = null;
    if (!consent || sending) return;
    if (!known()) {
      // Nobody is recognised: send no paths, tell the host only that the script runs.
      // The current page stays in memory, for an identify() or a consent that comes later.
      views = views.slice(-1);
      if (pinged) return;
    }
    var batch = known() ? views.splice(0, 20) : [];
    if (pinged && !batch.length && !link && !identity) return;
    pinged = true;
    sending = true;
    var sentLink = link;
    var sentIdentity = identity;
    w.fetch(endpoint, { method: "POST", body: payload(batch), keepalive: true, credentials: "omit" })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        if (!data) return;
        if (link === sentLink) link = null;
        if (identity === sentIdentity) identity = null;
        visitor = data.visitor || null;
        keep(visitor);
      })
      .catch(function () {})
      .then(function () {
        sending = false;
        if (views.length || link || identity) schedule(0);
      });
  }

  function schedule(ms) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(send, ms);
  }

  function view() {
    // Without consent not even in memory: consent() records the page it is given on.
    if (!consent) return;
    var path = w.location.pathname;
    var now = Date.now();
    // The same page twice in a row within a second: a replaceState, not a visit.
    if (path === lastPath && now - lastAt < 1000) return;
    lastPath = path;
    lastAt = now;
    views.push({ path: path, at: now });
    if (views.length > 50) views.splice(0, views.length - 50);
    schedule(1000);
  }

  function flush() {
    if (!consent || !known() || !views.length || !w.navigator.sendBeacon) return;
    var body = payload(views.splice(0, 20));
    try {
      w.navigator.sendBeacon(endpoint, new Blob([body], { type: "text/plain" }));
    } catch (e) {}
  }

  function wrap(name) {
    var original = w.history[name];
    if (typeof original !== "function") return;
    w.history[name] = function () {
      var out = original.apply(this, arguments);
      view();
      return out;
    };
  }

  var api = {
    loaded: true,
    identify: function (email, token) {
      if (typeof email !== "string" || typeof token !== "string") return;
      identity = { email: email, token: token };
      schedule(0);
    },
    consent: function () {
      if (consent) return;
      consent = true;
      visitor = load();
      view();
      schedule(0);
    },
    reset: function () {
      visitor = null;
      identity = null;
      link = null;
      keep(null);
    },
    push: function (call) {
      if (!call || typeof call.length !== "number") return;
      var fn = api[call[0]];
      if (typeof fn === "function" && call[0] !== "push") fn.apply(api, Array.prototype.slice.call(call, 1));
    }
  };

  if (consent) visitor = load();
  w.senlo = api;
  wrap("pushState");
  wrap("replaceState");
  w.addEventListener("popstate", view);
  d.addEventListener("visibilitychange", function () {
    if (d.visibilityState === "hidden") flush();
  });
  w.addEventListener("pagehide", flush);

  if (queued && typeof queued.length === "number") {
    for (var i = 0; i < queued.length; i++) api.push(queued[i]);
  }
  if (consent) {
    view();
    schedule(0);
  }
}`;

/** What `/s.js` serves. */
export const TRACKER_SCRIPT = `/*! Senlo website tracking, https://senlo.io */\n(${TRACKER_FUNCTION})(window, document);\n`;
