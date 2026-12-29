/**
 * deesca.com/join: the invited partner writes their side here, in the browser.
 *
 * No app and no sign-up: an ANONYMOUS Supabase session (the same kind the app opens at
 * first launch) redeems the code through join_room(), writes its own row in
 * mediation_submissions, and reads the finished treaty off the room. Every rule is
 * enforced by the database (supabase/mediation-rooms-schema.sql), not by this file.
 *
 * RULES
 * - The code is only redeemed on an explicit tap. join_room() takes the single partner
 *   seat for good, so a link preview or the host testing their own link must not.
 * - Never select `rounds` off the room. It is history for the app, and nothing here
 *   needs it. The page promises "they never see what you write", in both directions.
 * - Text from people or the model goes in with textContent, never innerHTML.
 * - The query parameter is `c`, never `code` (see constants/links.ts).
 * - No analytics here. A web join is marked `source: web_join` on the anonymous user.
 */
(function () {
  'use strict';

  // The publishable key is public by design (it ships inside the app); row-level
  // security is the boundary. On localhost the page talks to the test server instead
  // (supabase/tests/web-join/server.mjs), so trying it never touches real rooms.
  var LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var API = LOCAL ? location.origin + '/_api' : 'https://sifbnszqecvgsiykwlbc.supabase.co';
  var KEY = LOCAL ? 'local-test' : 'sb_publishable_E80zyel9wtoub5mGx1YZnw_kASpowBF';
  var APP_STORE = 'https://apps.apple.com/app/id6780991520';
  var SESSION = 'deesca.join.session';
  var ANDROID = /Android/i.test(navigator.userAgent);

  // ── language ─────────────────────────────────────────────────────────────
  var ALL = window.DEESCA_JOIN_STRINGS;
  var lang = 'en';
  (navigator.languages || [navigator.language || 'en']).some(function (l) {
    var two = String(l).slice(0, 2).toLowerCase();
    if (!ALL[two]) return false;
    lang = two;
    return true;
  });
  document.documentElement.lang = lang;
  function t(key, vars) {
    var s = ALL[lang][key] || ALL.en[key] || key;
    Object.keys(vars || {}).forEach(function (k) { s = s.replace('{' + k + '}', vars[k]); });
    return s;
  }
  document.title = t('title') + ' · Deesca';

  // ── tiny DOM helper ──────────────────────────────────────────────────────
  var view = document.getElementById('view');
  function el(tag, props, kids) {
    var n = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === 'text') n.textContent = props[k];
      else if (k === 'on') n.addEventListener('click', props[k]);
      else n.setAttribute(k, props[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }
  function show(name, kids) {
    var changed = view.getAttribute('data-view') !== name;
    view.setAttribute('data-view', name);
    view.replaceChildren.apply(view, kids.filter(Boolean));
    if (changed) window.scrollTo(0, 0);
  }
  function button(label, kind, on) { return el('button', { type: 'button', class: 'btn ' + kind, text: label, on: on }); }

  // ── API ──────────────────────────────────────────────────────────────────
  // The store is named, not passed: with site data blocked, merely reading
  // window.localStorage throws, and the page used to stop at its title with no button.
  function read(store, key) { try { return JSON.parse(window[store].getItem(key)); } catch (e) { return null; } }
  function write(store, key, value) {
    try { value === null ? window[store].removeItem(key) : window[store].setItem(key, JSON.stringify(value)); } catch (e) { /* private mode */ }
  }
  // The seat lives in this browser's storage, and join_room() gives it once. Where
  // nothing can be stored, a reload would lose it for good: say so before taking it.
  var CAN_KEEP = (function () {
    try {
      window.localStorage.setItem(SESSION + '.probe', '1');
      window.localStorage.removeItem(SESSION + '.probe');
      return true;
    } catch (e) { return false; }
  })();
  var session = read('localStorage', SESSION);

  function http(method, path, body, headers) {
    var h = { apikey: KEY, 'Content-Type': 'application/json' };
    Object.keys(headers || {}).forEach(function (k) { h[k] = headers[k]; });
    return fetch(API + path, { method: method, headers: h, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) {
        return r.text().then(function (raw) {
          var data = null;
          try { data = raw ? JSON.parse(raw) : null; } catch (e) { /* not JSON */ }
          if (r.ok) return data;
          var err = new Error((data && (data.message || data.error || data.msg)) || 'HTTP ' + r.status);
          err.status = r.status;
          throw err;
        });
      });
  }
  function keep(s) {
    session = s && { access: s.access_token, refresh: s.refresh_token, uid: s.user.id, until: Date.now() + s.expires_in * 1000 };
    write('localStorage', SESSION, session);
  }
  function signIn() {
    // Another tab of this invite may have joined since this one loaded. Signing up
    // again would replace its session in storage, and both tabs would lose the seat.
    session = read('localStorage', SESSION) || session;
    if (session) return Promise.resolve();
    return http('POST', '/auth/v1/signup', { data: { source: 'web_join', locale: lang } }).then(keep);
  }
  // One refresh at a time: Supabase rotates the refresh token, and two parallel
  // refreshes would present the same one twice.
  var refreshing = null;
  function fresh() {
    // Tapping the invite again opens a second tab. Whichever tab refreshed last holds
    // the live token, so take what is stored over what this tab remembers: presenting
    // an old one can cost the whole browser its seat, and join_room() gives no second.
    session = read('localStorage', SESSION) || session;
    if (!session) return Promise.reject(new Error('signed out'));
    if (session.until - Date.now() > 60000) return Promise.resolve();
    var used = session.refresh;
    refreshing = refreshing || http('POST', '/auth/v1/token?grant_type=refresh_token', { refresh_token: used })
      .then(keep, function (e) {
        // Refused for good (not merely offline): this browser has lost its seat, unless
        // another tab refreshed at the same moment and stored a newer token.
        if (e.status === 400 || e.status === 401 || e.status === 403) {
          var now = read('localStorage', SESSION);
          if (now && now.refresh !== used) { session = now; return; }
          keep(null);
        }
        throw e;
      })
      .finally(function () { refreshing = null; });
    return refreshing;
  }
  function api(method, path, body, headers) {
    return fresh().then(function () {
      var h = { Authorization: 'Bearer ' + session.access };
      Object.keys(headers || {}).forEach(function (k) { h[k] = headers[k]; });
      return http(method, path, body, h);
    });
  }

  // ── state ────────────────────────────────────────────────────────────────
  var COLS = 'id,status,current_round,result,creator_resolved,partner_resolved';
  var code = (new URLSearchParams(location.search).get('c') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  var room = null;
  var known = false;      // the room has been loaded once, so an empty answer means it is gone
  var mine = false;       // my side of the CURRENT round is in
  var kicked = 0;         // the round this page last asked the server to write up
  var writing = false;    // that request is on the wire
  var addRound = 0;       // the follow-up round I chose to answer
  var timer = null;
  var DRAFT = 'deesca.join.draft.' + code;

  function load() {
    return api('GET', '/rest/v1/mediation_rooms?select=' + COLS + '&code=eq.' + code).then(function (rows) {
      room = rows[0] || null;
      if (!room) return null;
      known = true;
      return api('GET', '/rest/v1/mediation_submissions?select=round&room_id=eq.' + room.id +
        '&user_id=eq.' + session.uid + '&round=eq.' + room.current_round).then(function (subs) {
        mine = subs.length > 0;
        return room;
      });
    });
  }

  function writeUp() {
    kicked = room.current_round;
    writing = true;
    // The answer also lands on the room, which is what gets rendered; a failure leaves
    // the room 'ready' again, and paint() turns that into a retry.
    return api('POST', '/functions/v1/mediate-room', { roomId: room.id, locale: lang })
      .catch(function () {})
      .then(load)
      .catch(function () {})
      .then(function () { writing = false; paint(); });
  }

  // Poll only while something can change without us, and only while the page is seen.
  function schedule() {
    clearTimeout(timer);
    if (!room || room.status === 'closed' || document.hidden) return;
    var composing = view.getAttribute('data-view') === 'write';
    if (composing) return;
    timer = setTimeout(function () { load().catch(function () {}).then(paint); }, room.status === 'analyzed' ? 15000 : 4000);
  }
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && room) load().catch(function () {}).then(paint);
  });

  var painted = '';
  function paint() {
    if (!room) {
      if (known) goneView();
      return;
    }
    if (room.status === 'ready' && kicked !== room.current_round) writeUp();
    // Repaint only on a real change, so a poll never closes a dialog or moves the page.
    var now = [room.status, room.current_round, mine, writing, addRound, room.creator_resolved, room.partner_resolved].join();
    if (now !== painted) {
      painted = now;
      if (room.status === 'closed' || room.status === 'analyzed') treatyView();
      else if (room.status === 'analyzing' || room.status === 'ready') {
        if (room.status === 'ready' && !writing) failedView(); else waitView(true);
      }
      else if (mine) waitView(false);
      else if (room.result && addRound !== room.current_round) treatyView();
      else writeView();
    }
    schedule();
  }

  // ── views ────────────────────────────────────────────────────────────────
  function assurance(b, text) {
    return el('li', {}, [
      el('span', { class: 'tick', 'aria-hidden': 'true', text: '✓' }),
      el('span', {}, [el('b', { text: t(b) }), document.createTextNode(' ' + t(text))]),
    ]);
  }

  function introView(error) {
    var go = button(t('start'), 'primary', function () {
      go.disabled = true;
      go.textContent = t('oneMoment');
      signIn()
        // Already in (the first load failed, or a double visit)? Then don't knock twice:
        // join_room() would answer room_full to the very person who is in it.
        .then(load)
        .then(function (r) { return r || api('POST', '/rest/v1/rpc/join_room', { p_code: code }).then(load); })
        .then(paint)
        .catch(function (e) { introView(joinError(e)); });
    });
    show('intro', [
      el('h1', { text: t('title') }),
      el('p', { class: 'lede', text: t('lede') }),
      el('div', { class: 'actions' }, [
        CAN_KEEP ? go : null,
        CAN_KEEP ? el('p', { class: 'under', text: t('startNote') }) : null,
        error ? el('p', { class: 'error', role: 'alert', text: error }) : null,
        ANDROID ? null : el('a', { class: 'btn secondary', href: 'truceful://rooms?join=' + code, text: t('haveApp') }),
      ]),
      el('ul', { class: 'assurances' }, [assurance('a1b', 'a1'), assurance('a2b', 'a2'), assurance('a3b', 'a3')]),
      el('p', { class: 'foot', text: t('hostNote') }),
    ]);
  }

  function joinError(e) {
    var known = { invalid_code: 'eInvalid', code_expired: 'eExpired', room_full: 'eFull', room_not_joinable: 'eClosed', cannot_join_own_room: 'eOwn' };
    var hit = Object.keys(known).filter(function (k) { return String(e.message).indexOf(k) >= 0; })[0];
    return t(hit ? known[hit] : 'eNet');
  }

  function codeView() {
    var input = el('input', { class: 'field', id: 'codeInput', maxlength: '6', autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false' });
    var form = el('form', {}, [
      el('div', { class: 'fieldwrap' }, [el('label', { for: 'codeInput', text: t('codeLabel') }), input]),
      el('button', { type: 'submit', class: 'btn primary', text: t('continue') }),
    ]);
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var c = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (c.length === 6) location.search = '?c=' + c;
    });
    show('code', [el('h1', { text: t('noCodeTitle') }), el('p', { class: 'lede', text: t('noCode') }), form]);
  }

  function writeView() {
    var round = room.current_round;
    var saved = read('sessionStorage', DRAFT) || {};
    var name = el('input', { class: 'field', id: 'name', maxlength: '40', autocomplete: 'given-name' });
    var side = el('textarea', { class: 'field', id: 'side', maxlength: '8000', placeholder: t('sidePh') });
    name.value = saved.name || '';
    side.value = saved.round === round ? saved.side || '' : '';
    var error = el('p', { class: 'error', role: 'alert' });
    function draft() {
      error.textContent = '';
      write('sessionStorage', DRAFT, { name: name.value, side: side.value, round: round });
    }
    name.addEventListener('input', draft);
    side.addEventListener('input', draft);

    var legal = el('p', { class: 'legal' });
    t('agree').split(/(\{privacy\}|\{terms\})/).forEach(function (part) {
      if (part === '{privacy}') legal.appendChild(el('a', { href: '/privacy/', target: '_blank', rel: 'noopener', text: t('privacy') }));
      else if (part === '{terms}') legal.appendChild(el('a', { href: '/terms/', target: '_blank', rel: 'noopener', text: t('terms') }));
      else legal.appendChild(document.createTextNode(part));
    });

    var send = button(t('send'), 'primary', function () {
      var text = side.value.trim();
      error.textContent = '';
      if (text.length < 2) { error.textContent = t('eShort'); side.focus(); return; }
      send.disabled = true;
      send.textContent = t('oneMoment');
      // Consent is recorded BEFORE the words leave: the other partner's phone may start
      // the write-up the moment this side lands. No recorded consent, no send.
      api('PATCH', '/rest/v1/profiles?id=eq.' + session.uid + '&select=id', { ai_consent_at: new Date().toISOString() }, { Prefer: 'return=representation' })
        .then(function (rows) {
          if (!rows || !rows.length) throw new Error('consent not saved');
          return api('POST', '/rest/v1/mediation_submissions?on_conflict=room_id,user_id,round',
            { room_id: room.id, user_id: session.uid, content: text, display_name: name.value.trim() || null, round: round },
            { Prefer: 'resolution=merge-duplicates,return=minimal' });
        })
        .then(function () {
          // Keep the name for a later round; the words themselves leave this browser.
          write('sessionStorage', DRAFT, { name: name.value });
          mine = true;
          return load().catch(function () {});
        })
        .then(function () { paint(); })
        .catch(function () {
          // It may have arrived and only the answer got lost. Look before saying it failed.
          return load().catch(function () {}).then(function () {
            if (mine || !room) { paint(); return; }
            error.textContent = t('eSend');
            send.disabled = false;
            send.textContent = t('send');
          });
        });
    });

    show('write', [
      el('h1', { text: t(round > 1 ? 'writeAgain' : 'write') }),
      el('p', { class: 'lede', text: t('writeSub') }),
      el('div', { class: 'fieldwrap' }, [el('label', { for: 'name', text: t('name') }), name]),
      el('div', { class: 'fieldwrap' }, [
        el('label', { for: 'side', text: t('side') }), side,
        el('p', { class: 'hint', text: t('dictate') }),
      ]),
      el('p', { class: 'legal', text: t('disclosure') }),
      legal,
      send,
      error,
      el('div', { class: 'again' }, [eraseLink()]),
    ]);
  }

  function waitView(bothIn) {
    show(bothIn ? 'writing' : 'waiting', [
      el('div', { class: 'orb', 'aria-hidden': 'true' }),
      el('h1', { text: t(bothIn ? 'bothIn' : 'sideIn') }),
      el('p', { class: 'lede', text: t(bothIn ? 'writingUp' : 'waiting') }),
      bothIn ? null : eraseLink(),
    ]);
  }

  // The other person closed the room, or deleted their account.
  function goneView() {
    clearTimeout(timer);
    painted = '';
    show('gone', [el('h1', { text: t('title') }), el('p', { class: 'lede', text: t('eClosed') })]);
  }

  function failedView() {
    show('failed', [
      el('h1', { text: t('bothIn') }),
      el('p', { class: 'lede', text: t('eWriteUp') }),
      button(t('retry'), 'primary', function () { writeUp(); paint(); }),
    ]);
  }

  function list(title, items, ordered) {
    items = (items || []).filter(function (s) { return s && s.trim(); });
    if (!items.length) return null;
    return el('section', { class: 'card' }, [
      el('h2', { text: t(title) }),
      el(ordered ? 'ol' : 'ul', {}, items.map(function (s) { return el('li', { text: s }); })),
    ]);
  }

  // The host is always first and the invited partner second (mediate-room writes it so).
  function who(name, i) {
    if (i === 1) return t('you');
    return !name || /^Partner [AB]$/.test(name) ? t('partner') : name;
  }

  function treatyView() {
    var r = room.result;
    var newRound = room.status !== 'analyzed' && room.status !== 'closed';
    var error = el('p', { class: 'error', role: 'alert' });
    var action = null;
    if (newRound) {
      action = button(t('addRound'), 'primary', function () { addRound = room.current_round; paint(); });
    } else if (room.status === 'analyzed' && !room.partner_resolved) {
      action = button(t('resolve'), 'primary', function () {
        action.disabled = true;
        api('POST', '/rest/v1/rpc/vote_resolve', { p_room_id: room.id })
          .then(load).then(paint)
          .catch(function () { error.textContent = t('eNet'); action.disabled = false; });
      });
    }
    var notice = newRound ? 'newRound'
      : room.status === 'closed' ? 'closed'
      : room.partner_resolved ? 'youResolved'
      : room.creator_resolved ? 'theyResolved' : null;

    show('treaty' + room.current_round, [
      notice ? el('p', { class: 'notice', text: t(notice) }) : null,
      el('p', { class: 'kicker', text: t('treaty') }),
      el('h1', { text: r.title }),
      el('p', { class: 'lede', text: r.summary }),
      list('common', r.commonGround),
      el('div', {}, (r.perspectives || []).map(function (p, i) {
        return el('section', { class: 'card' }, [
          el('h2', { text: who(p.name, i) }),
          el('h3', { text: t('feel') }), el('p', { text: p.feeling }),
          el('h3', { text: t('need') }), el('p', { text: p.needs }),
        ]);
      })),
      list('agreements', r.agreements, true),
      list('next', r.nextSteps),
      // Your partner sees these numbers in the app, so they are shown to you too.
      (r.scores || []).length ? el('section', { class: 'card' }, [el('h2', { text: t('communication') })]
        .concat(r.scores.map(function (s, i) {
          var v = Math.max(0, Math.min(10, Number(s.communication) || 0));
          var bar = el('i');
          bar.style.width = v * 10 + '%';
          return el('div', { class: 'score' }, [
            el('span', { text: who(s.name, i) }), el('span', { text: v + '/10' }),
            el('div', { class: 'track' }, [bar]),
          ]);
        }), [el('p', { class: 'hint', text: t('scoreNote') })])) : null,
      r.closing ? el('p', { class: 'lede', text: r.closing }) : null,
      action,
      action && !newRound ? el('p', { class: 'under', text: t('resolveNote') }) : null,
      error,
      el('section', { class: 'card again' }, [
        el('h2', { text: t('appTitle') }),
        el('p', { text: t('appBody') }),
        el('div', { class: 'gap' }),
        ANDROID
          ? el('a', { class: 'btn secondary', href: '/android/', text: t('getAndroid') })
          : el('a', { class: 'btn secondary', href: APP_STORE, text: t('getApp') }),
      ]),
      eraseLink(),
      el('p', { class: 'foot', text: t('disclaimer') }),
    ]);
  }

  // Someone without the app has no Settings screen, so the way out lives here.
  function eraseLink() {
    return el('button', { type: 'button', class: 'quiet', text: t('erase'), on: eraseView });
  }
  function eraseView() {
    clearTimeout(timer);
    var error = el('p', { class: 'error', role: 'alert' });
    var yes = button(t('eraseYes'), 'danger', function () {
      yes.disabled = true;
      api('POST', '/functions/v1/delete-account', {}).then(function () {
        keep(null);
        write('sessionStorage', DRAFT, null);
        room = null;
        known = false;
        show('erased', [el('h1', { text: t('erased') }), el('p', { class: 'lede', text: t('erasedBody') })]);
      }).catch(function () { error.textContent = t('eNet'); yes.disabled = false; });
    });
    show('erase', [
      el('h1', { text: t('eraseTitle') }),
      el('p', { class: 'lede', text: t('eraseBody') }),
      el('div', { class: 'actions' }, [button(t('eraseNo'), 'primary', function () { painted = ''; paint(); }), yes]),
      error,
    ]);
  }

  // ── start ────────────────────────────────────────────────────────────────
  document.querySelector('#foot a').textContent = t('privacy');
  if (code.length !== 6) codeView();
  else if (!session) introView(CAN_KEEP ? undefined : t('eStorage'));
  else load().then(function (r) { r ? paint() : introView(); }, function () {
    // A dead session starts over; a dropped connection must not look like a fresh invite.
    introView(session ? t('eNet') : undefined);
  });
})();
