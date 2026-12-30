/* kimi-smooth-stream v2.1.0
 * DOM-level smooth reveal for Kimi Code desktop/web.
 * Injects into resources/desktop-dist/boot.js. No dependencies.
 *
 * Kimi's markstream renderer already commits streamed markdown at ~20 fps
 * (smoothStreaming). v1 truncated text nodes every frame, fighting that
 * renderer and forcing a reflow per frame. v2 leaves DOM text untouched:
 * each streaming .markdown-renderer (reply markdown) and .think-text
 * (thinking block <pre>) gets a character cursor of already revealed chars,
 * and not-yet-revealed chars are made transparent with CSS Custom Highlight.
 * The cursor advances once per animation frame at an adaptive rate, so height
 * only changes when Kimi itself commits a batch.
 */
;(function () {
  'use strict'
  if (window.__kimiSmoothStream) return

  var STORAGE_KEY = 'kimi-smooth-stream:v1'
  var SCOPE_SEL = '.markdown-renderer,.think-text'
  var DEFAULTS = {
    enabled: true,
    pace: 'silky',
    fade: true,
    motion: 'auto',
    thinkRunning: 'expanded',
    thinkSettled: 'expanded',
  }
  var CPS = { silky: 65, balanced: 130, realtime: 0 }
  var FADE_MS = 150
  var FADE_MIN_CHARS = 4
  var FADE_MAX_CHARS = 1200
  var FADE_BUCKETS = 10
  var CATCHUP_TAU_ACTIVE = 0.06
  var CATCHUP_TAU_IDLE = 0.28
  var CATCHUP_IDLE_AFTER_MS = 120
  var MAX_CPS = 6000
  var MAX_BACKLOG = 2500
  var RESET_GROWTH_CHARS = 1200
  var INITIAL_TAIL_CHARS = 80
  var QUIET_AFTER_LOAD_MS = 1200
  var QUIET_AFTER_RESET_MS = 400
  var THINK_SETTLE_WINDOW_MS = 4000

  var settings = loadSettings()
  var scopes = new Map()      // .markdown-renderer / .think-text el -> scope
  var animating = new Set()   // scopes currently being revealed
  var trackedThinks = new WeakSet()
  var userThinks = new WeakSet()
  var lastStreamingThinkAt = -1
  var settleTimer = 0
  var rafId = 0
  var lastTs = 0
  var hideGroup = null
  var fadeGroups = null
  var fadeStyle = null
  var fadeReady = false
  var panelHost = null
  var observer = null
  var quietUntil = performance.now() + QUIET_AFTER_LOAD_MS
  var lastPath = location.pathname
  var FOLLOW_SLOP_PX = 2
  var PIN_MAX_MS = 500
  var PIN_USER_UP_PX = 4
  var pinRaf = 0
  var pinUntil = 0
  var pinTop = 0
  var pinHeight = 0
  var pinWheel = null

  function getActiveSid() {
    var el = document.querySelector('.se.on[data-session-id]')
    return el ? (el.getAttribute('data-session-id') || '') : ''
  }
  var lastSid = ''

  function loadSettings() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY)
      if (!raw) return Object.assign({}, DEFAULTS)
      return normalize(JSON.parse(raw))
    } catch (e) {
      return Object.assign({}, DEFAULTS)
    }
  }

  function normalize(p) {
    p = p && typeof p === 'object' ? p : {}
    return {
      enabled: p.enabled !== false,
      pace: p.pace === 'realtime' || p.pace === 'balanced' ? p.pace : 'silky',
      fade: p.fade !== false,
      motion: p.motion === 'force-smooth' || p.motion === 'force-reduced' ? p.motion : 'auto',
      thinkRunning: p.thinkRunning === 'collapsed' ? 'collapsed' : 'expanded',
      thinkSettled: p.thinkSettled === 'collapsed' ? 'collapsed' : 'expanded',
    }
  }

  function saveSettings() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)) } catch (e) {}
  }

  function reducedMotion() {
    if (settings.motion === 'force-reduced') return true
    if (settings.motion === 'force-smooth') return false
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches } catch (e) { return false }
  }

  function pacingEnabled() {
    return settings.enabled && !reducedMotion() && (CPS[settings.pace] || 0) > 0
  }

  function fadeSupported() {
    return typeof CSS !== 'undefined' && !!CSS.highlights && typeof Highlight === 'function' && typeof Range === 'function'
  }

  function canAnimate() {
    return pacingEnabled() && fadeSupported()
  }

  function fadeEnabled() {
    return canAnimate() && settings.fade
  }

  /* ---------- highlight painting ---------- */

  function ensureFade() {
    if (fadeReady || !fadeSupported() || !document.head) return
    fadeStyle = document.createElement('style')
    fadeStyle.setAttribute('data-kimi-smooth-stream', 'fade')
    var css = '::highlight(kimi-ss-hide){color:transparent}\n'
    for (var b = 0; b < FADE_BUCKETS; b++) {
      var pct = Math.round((0.26 + 0.69 * (b + 1) / FADE_BUCKETS) * 100)
      css += '::highlight(kimi-ss-fade-' + b + '){color:color-mix(in srgb, currentColor ' + pct + '%, transparent)}\n'
    }
    fadeStyle.textContent = css
    document.head.appendChild(fadeStyle)
    hideGroup = new Highlight()
    CSS.highlights.set('kimi-ss-hide', hideGroup)
    fadeGroups = []
    for (var i = 0; i < FADE_BUCKETS; i++) {
      var g = new Highlight()
      fadeGroups.push(g)
      CSS.highlights.set('kimi-ss-fade-' + i, g)
    }
    fadeReady = true
  }

  function clearHighlights() {
    if (!fadeReady) return
    hideGroup.clear()
    for (var i = 0; i < FADE_BUCKETS; i++) fadeGroups[i].clear()
  }

  function locateIndex(scope, pos) {
    var segs = scope.segs
    var n = segs.length
    if (!n) return null
    if (pos <= 0) return { idx: 0, offset: 0 }
    if (pos >= scope.total) {
      var last = segs[n - 1]
      return { idx: n - 1, offset: last.len }
    }
    var lo = 0
    var hi = n - 1
    while (lo < hi) {
      var mid = (lo + hi) >> 1
      if (segs[mid].start + segs[mid].len < pos) lo = mid + 1
      else hi = mid
    }
    var s = segs[lo]
    var off = pos - s.start
    if (off < 0) off = 0
    if (off > s.len) off = s.len
    return { idx: lo, offset: off }
  }

  // Add ranges for [fromPos, toPos) one text node at a time, so excluded
  // nodes (buttons, aria-hidden UI) never get covered by a spanning range.
  function addSpan(group, scope, fromPos, toPos) {
    if (toPos <= fromPos) return
    var segs = scope.segs
    var a = locateIndex(scope, fromPos)
    var b = locateIndex(scope, toPos)
    if (!a || !b) return
    for (var k = a.idx; k <= b.idx; k++) {
      var seg = segs[k]
      if (!seg) continue
      var s = k === a.idx ? a.offset : 0
      var e = k === b.idx ? b.offset : seg.len
      if (e <= s) continue
      var r = document.createRange()
      r.setStart(seg.node, s)
      r.setEnd(seg.node, e)
      if (!r.collapsed) group.add(r)
    }
  }

  function fadeWindow(scope, now) {
    var rate = scope.lastRate || CPS[settings.pace] || 65
    var win = Math.round(rate * FADE_MS / 1000)
    if (win < FADE_MIN_CHARS) win = FADE_MIN_CHARS
    if (win > FADE_MAX_CHARS) win = FADE_MAX_CHARS
    if (scope.shown >= scope.total) {
      var k = 1 - Math.min(1, Math.max(0, (now - scope.lastAdvanceAt) / FADE_MS))
      win = Math.round(win * k)
    }
    return win
  }

  function paintAll(now) {
    if (!fadeReady) return
    hideGroup.clear()
    for (var i = 0; i < FADE_BUCKETS; i++) fadeGroups[i].clear()
    if (!animating.size) return
    var fading = fadeEnabled()
    animating.forEach(function (scope) {
      if (!scope.el || !scope.el.isConnected || !scope.segs.length) return
      if (scope.shown < scope.total) addSpan(hideGroup, scope, scope.shown, scope.total)
      if (fading && scope.shown > 0) {
        var win = fadeWindow(scope, now)
        if (win >= 2) {
          var wStart = Math.max(0, scope.shown - win)
          var span = scope.shown - wStart
          for (var b = 0; b < FADE_BUCKETS; b++) {
            // bucket 0 is the freshest part of the window (closest to shown) and
            // faintest; bucket FADE_BUCKETS-1 is the oldest and brightest.
            var from = wStart + Math.floor(span * (FADE_BUCKETS - 1 - b) / FADE_BUCKETS)
            var to = wStart + Math.floor(span * (FADE_BUCKETS - b) / FADE_BUCKETS)
            if (to > from) addSpan(fadeGroups[b], scope, from, to)
          }
        }
      }
    })
  }

  /* ---------- text scan ---------- */

  function isExcludedText(node) {
    var p = node.parentElement
    if (!p || !p.closest) return true
    return !!p.closest('button,[role="button"],[aria-hidden="true"],.sr-only,script,style,noscript,textarea')
  }

  function scanSegs(el) {
    var segs = []
    var total = 0
    if (!el || !el.ownerDocument) return { segs: segs, total: total }
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    var n
    while ((n = walker.nextNode())) {
      var v = n.nodeValue
      if (!v || !v.length) continue
      if (isExcludedText(n)) continue
      segs.push({ node: n, start: total, len: v.length })
      total += v.length
    }
    return { segs: segs, total: total }
  }

  /* ---------- streaming scopes ---------- */

  function getTailRoots() {
    var ams = document.querySelectorAll('.a-msg')
    var pool = ams.length ? ams : document.querySelectorAll(SCOPE_SEL)
    var out = []
    for (var i = pool.length - 1; i >= 0 && out.length < 2; i--) out.push(pool[i])
    return out
  }

  function isInTail(el, roots) {
    if (!roots || !roots.length) return false
    for (var i = 0; i < roots.length; i++) {
      var r = roots[i]
      if (r === el || (r.contains && r.contains(el))) return true
    }
    return false
  }

  function seedInitialScopes() {
    var els = document.querySelectorAll(SCOPE_SEL)
    for (var i = 0; i < els.length; i++) {
      if (scopes.has(els[i])) continue
      var sc = scanSegs(els[i])
      scopes.set(els[i], { el: els[i], segs: sc.segs, total: sc.total, shown: sc.total, credit: 0, lastAdvanceAt: 0, lastRate: 0, lastGrowAt: 0 })
    }
  }

  function resetScopesToFull() {
    animating.forEach(function (scope) { scope.shown = scope.total; scope.credit = 0 })
    animating.clear()
    clearHighlights()
  }

  function closestRenderer(node) {
    var el = node && node.nodeType === 3 ? node.parentElement : node
    if (!el || el.nodeType !== 1 || !el.closest) return null
    return el.closest(SCOPE_SEL)
  }

  function processFresh(el, now, quiet, tailRoots) {
    if (!el || !el.isConnected) return
    var sc = scanSegs(el)
    var scope = { el: el, segs: sc.segs, total: sc.total, shown: sc.total, credit: 0, lastAdvanceAt: 0, lastRate: 0, lastGrowAt: 0 }
    scopes.set(el, scope)
    if (quiet || !canAnimate()) return
    if (!isInTail(el, tailRoots)) return
    if (sc.total <= 0) {
      scope.shown = 0
      return
    }
    if (sc.total <= INITIAL_TAIL_CHARS) {
      scope.shown = 0
      scope.lastAdvanceAt = now
      scope.lastGrowAt = now
      animating.add(scope)
    }
  }

  function processDirty(el, now, quiet, tailRoots) {
    var scope = scopes.get(el)
    if (!scope) { processFresh(el, now, quiet, tailRoots); return }
    var oldTotal = scope.total
    var sc = scanSegs(el)
    scope.segs = sc.segs
    scope.total = sc.total
    if (scope.shown > sc.total) scope.shown = sc.total
    var inAnim = animating.has(scope)
    if (quiet) {
      if (inAnim) animating.delete(scope)
      scope.shown = sc.total
      scope.credit = 0
      return
    }
    var growth = sc.total - oldTotal
    if (growth > 0) scope.lastGrowAt = now
    if (inAnim) {
      if (growth > RESET_GROWTH_CHARS) {
        animating.delete(scope)
        scope.shown = sc.total
        scope.credit = 0
      }
      return
    }
    if (growth > 0 && growth <= RESET_GROWTH_CHARS && canAnimate() && isInTail(el, tailRoots)) {
      scope.shown = oldTotal
      if (scope.shown > sc.total) scope.shown = sc.total
      scope.credit = 0
      scope.lastAdvanceAt = now
      scope.lastRate = 0
      animating.add(scope)
      return
    }
    scope.shown = sc.total
    scope.credit = 0
  }

  /* ---------- animation loop ---------- */

  function tick(now) {
    rafId = 0
    var dt = lastTs ? Math.min(100, Math.max(0, now - lastTs)) : 16
    lastTs = now
    var animate = canAnimate()
    var fading = animate && settings.fade
    if (animating.size) {
      animating.forEach(function (scope) {
        if (!scope.el || !scope.el.isConnected) { animating.delete(scope); return }
        var backlog = scope.total - scope.shown
        if (backlog > 0) {
          if (!animate) {
            scope.shown = scope.total
            scope.credit = 0
            scope.lastAdvanceAt = now
            scope.lastRate = 0
            animating.delete(scope)
            return
          }
          if (backlog > MAX_BACKLOG) {
            scope.shown = scope.total - MAX_BACKLOG
            scope.credit = 0
            backlog = MAX_BACKLOG
          }
          var idle = now - (scope.lastGrowAt || 0)
          var tau = idle > CATCHUP_IDLE_AFTER_MS ? CATCHUP_TAU_IDLE : CATCHUP_TAU_ACTIVE
          var base = CPS[settings.pace] || 65
          var rate = Math.max(base, backlog / tau)
          if (rate > MAX_CPS) rate = MAX_CPS
          scope.credit += rate * dt / 1000
          var step = Math.floor(scope.credit)
          if (step > 0) {
            scope.credit -= step
            scope.shown = Math.min(scope.total, scope.shown + step)
            scope.lastAdvanceAt = now
            scope.lastRate = rate
          }
        } else {
          if (!fading || now - scope.lastAdvanceAt >= FADE_MS) {
            scope.shown = scope.total
            scope.credit = 0
            animating.delete(scope)
          }
        }
      })
    }
    paintAll(now)
    if (animating.size) {
      rafId = requestAnimationFrame(tick)
    } else {
      lastTs = 0
      clearHighlights()
    }
  }

  function wake() {
    if (!rafId && animating.size) rafId = requestAnimationFrame(tick)
  }

  /* ---------- mutations ---------- */

  function onMutations(records) {
    var i, j, r, n
    for (i = 0; i < records.length; i++) {
      r = records[i]
      if (r.type === 'attributes') {
        if (r.target && r.target.classList && r.target.classList.contains('think')) syncThink(r.target)
      } else if (r.type === 'childList') {
        for (j = 0; j < r.addedNodes.length; j++) {
          n = r.addedNodes[j]
          if (n.nodeType === 1) scanThinkIn(n)
        }
      }
    }

    ensureFade()
    var now = performance.now()
    if (location.pathname !== lastPath) {
      lastPath = location.pathname
      quietUntil = now + QUIET_AFTER_LOAD_MS
      resetScopesToFull()
    }
    var sidNow = getActiveSid()
    if (sidNow !== lastSid) {
      if (lastSid && sidNow) {
        quietUntil = now + QUIET_AFTER_LOAD_MS
        resetScopesToFull()
      }
      lastSid = sidNow
    }

    var dirty = null
    var fresh = null
    function markRenderer(el) {
      if (!el) return
      if (scopes.has(el)) {
        if (!dirty) dirty = new Set()
        dirty.add(el)
      } else {
        if (!fresh) fresh = new Set()
        fresh.add(el)
      }
    }

    for (i = 0; i < records.length; i++) {
      r = records[i]
      if (r.type === 'attributes') continue
      if (r.type === 'characterData') {
        var cr = closestRenderer(r.target)
        if (cr) markRenderer(cr)
        continue
      }
      if (r.type === 'childList') {
        var host = closestRenderer(r.target)
        if (host) markRenderer(host)
        for (j = 0; j < r.addedNodes.length; j++) {
          n = r.addedNodes[j]
          if (n.nodeType === 3) {
            if (host) continue
            var th = closestRenderer(n.parentNode)
            if (th) markRenderer(th)
          } else if (n.nodeType === 1) {
            if (host) continue
            if (n.matches && n.matches(SCOPE_SEL)) markRenderer(n)
            else if (n.querySelectorAll) {
              var inner = n.querySelectorAll(SCOPE_SEL)
              for (var q = 0; q < inner.length; q++) markRenderer(inner[q])
            }
          }
        }
        continue
      }
    }

    if (!dirty && !fresh) return

    var tailRoots = getTailRoots()
    var quiet = now < quietUntil
    if (fresh && fresh.size >= 3) {
      quiet = true
      quietUntil = Math.max(quietUntil, now + QUIET_AFTER_RESET_MS)
    }
    if (quiet && animating.size) {
      animating.forEach(function (sc) { sc.shown = sc.total; sc.credit = 0 })
      animating.clear()
    }

    if (fresh) fresh.forEach(function (el) { processFresh(el, now, quiet, tailRoots) })
    if (dirty) dirty.forEach(function (el) { processDirty(el, now, quiet, tailRoots) })
    scopes.forEach(function (sc, el) { if (!el.isConnected) scopes.delete(el) })

    if (animating.size) {
      paintAll(now)
      wake()
    } else {
      clearHighlights()
    }
  }

  /* ---------- thinking block disclosure ---------- */

  function sweepSettledThinks() {
    if (lastStreamingThinkAt < 0) return
    if (performance.now() - lastStreamingThinkAt > THINK_SETTLE_WINDOW_MS) return
    var all = document.querySelectorAll('.think')
    if (!all.length) return
    var last = all[all.length - 1]
    trackedThinks.add(last)
    syncThink(last)
  }

  function startSettleWatch() {
    if (settleTimer) return
    settleTimer = setInterval(function () {
      if (lastStreamingThinkAt < 0 || performance.now() - lastStreamingThinkAt > THINK_SETTLE_WINDOW_MS) {
        clearInterval(settleTimer)
        settleTimer = 0
        return
      }
      sweepSettledThinks()
    }, 200)
  }

  function getScroller() {
    return document.querySelector('.panes.chat-scroll') || document.querySelector('.panes')
  }

  function wasFollowing(sc) {
    if (!sc) return false
    if (sc.classList.contains('is-following')) return true
    return sc.scrollHeight - sc.scrollTop - sc.clientHeight <= FOLLOW_SLOP_PX
  }

  // Clicking a finished .think-head makes Kimi's scroll engine call hold():
  // it anchors to that element for 200ms and only resumes following when the
  // scroller is within ~1px of the bottom at expiry, or when a downward scroll
  // lands within its 24px followThreshold while anchored. A single scroll write
  // two frames later misses both when the scroller is already at the bottom
  // (gap 0, no scroll event) or when the engine's own sync lags one frame.
  // Keep pinning to the bottom every frame until is-following returns; stop
  // as soon as the user scrolls up so we never fight manual scrolling.
  function stopPin() {
    if (pinRaf) {
      cancelAnimationFrame(pinRaf)
      pinRaf = 0
    }
    if (pinWheel) {
      window.removeEventListener('wheel', pinWheel, true)
      pinWheel = null
    }
  }

  function pinFrame() {
    pinRaf = 0
    var sc = getScroller()
    if (!sc || !sc.isConnected) { stopPin(); return }
    if (sc.classList.contains('is-following')) { stopPin(); return }
    if (performance.now() > pinUntil) { stopPin(); return }
    var cur = sc.scrollTop
    var sh = sc.scrollHeight
    if (cur < pinTop - PIN_USER_UP_PX) {
      if (sh < pinHeight - 1) {
        pinTop = cur
      } else {
        stopPin()
        return
      }
    }
    pinHeight = sh
    if (sh - cur - sc.clientHeight > 0) {
      sc.scrollTop = sh
      pinTop = sc.scrollTop
    }
    pinRaf = requestAnimationFrame(pinFrame)
  }

  function scheduleScrollRestore(sc) {
    if (!sc) return
    pinUntil = performance.now() + PIN_MAX_MS
    if (pinRaf) return
    pinTop = sc.scrollTop
    pinHeight = sc.scrollHeight
    if (!pinWheel) {
      pinWheel = function (e) {
        if (e.deltaY < 0) stopPin()
      }
      window.addEventListener('wheel', pinWheel, { passive: true, capture: true })
    }
    pinRaf = requestAnimationFrame(pinFrame)
  }

  function syncThink(el) {
    if (!el || !el.classList || !el.classList.contains('think')) return
    if (userThinks.has(el)) return
    var streaming = el.classList.contains('streaming')
    if (streaming) {
      lastStreamingThinkAt = performance.now()
      if (!trackedThinks.has(el)) {
        trackedThinks.add(el)
        startSettleWatch()
      }
    } else if (!trackedThinks.has(el)) {
      // A finished message may rebuild its .think node right after streaming
      // ends; adopt those fresh nodes for a short window.
      if (lastStreamingThinkAt < 0 || performance.now() - lastStreamingThinkAt > THINK_SETTLE_WINDOW_MS) return
      trackedThinks.add(el)
    }
    if (!settings.enabled) return
    var open = el.classList.contains('open')
    var want = streaming
      ? settings.thinkRunning !== 'collapsed'
      : settings.thinkSettled === 'expanded'
    if (open === want) return
    var head = el.querySelector('.think-head')
    if (!head) return
    var sc = getScroller()
    var following = wasFollowing(sc)
    head.click()
    if (!streaming && following) scheduleScrollRestore(sc)
  }

  function scanThinkIn(node) {
    if (!node || node.nodeType !== 1) return
    if (node.classList && node.classList.contains('think')) syncThink(node)
    if (!node.querySelectorAll) return
    var list = node.querySelectorAll('.think')
    for (var i = 0; i < list.length; i++) syncThink(list[i])
  }

  function applySettings() {
    if (!canAnimate()) resetScopesToFull()
    var thinks = document.querySelectorAll('.think')
    for (var k = 0; k < thinks.length; k++) {
      if (trackedThinks.has(thinks[k]) || thinks[k].classList.contains('streaming')) syncThink(thinks[k])
    }
    refreshPanel()
  }

  /* ---------- settings panel (Alt+Shift+S) ---------- */

  var PANEL_CSS =
    '.host{all:initial;position:fixed;top:64px;right:16px;z-index:2147483647}' +
    '.card{width:264px;padding:12px 14px;border-radius:12px;font:13px/1.5 system-ui,"Segoe UI",sans-serif;' +
    'background:color-mix(in srgb,Canvas 94%,transparent);color:CanvasText;border:1px solid color-mix(in srgb,CanvasText 16%,transparent);' +
    'box-shadow:0 10px 34px rgba(0,0,0,.28)}' +
    '.row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:8px 0}' +
    '.title{font-weight:600;font-size:13px;display:flex;justify-content:space-between;align-items:center}' +
    '.close{cursor:pointer;border:none;background:none;color:inherit;font-size:16px;line-height:1;padding:2px 4px}' +
    '.seg{display:flex;border:1px solid color-mix(in srgb,CanvasText 18%,transparent);border-radius:8px;overflow:hidden}' +
    '.seg button{cursor:pointer;border:none;background:none;color:inherit;padding:3px 10px;font:inherit}' +
    '.seg button.on{background:color-mix(in srgb,AccentColor 78%,Canvas);color:Canvas}' +
    '.hint{font-size:11px;opacity:.65;margin-top:6px}' +
    'input[type=checkbox]{width:16px;height:16px;accent-color:AccentColor;cursor:pointer}' +
    'select{font:inherit;background:Canvas;color:CanvasText;border:1px solid color-mix(in srgb,CanvasText 18%,transparent);border-radius:6px;padding:2px 6px}'

  function togglePanel() {
    if (panelHost) {
      panelHost.remove()
      panelHost = null
      return
    }
    panelHost = document.createElement('div')
    panelHost.setAttribute('data-kimi-smooth-stream', 'panel')
    var shadow = panelHost.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<style>' + PANEL_CSS + '</style>' +
      '<div class="host"><div class="card">' +
      '<div class="title"><span>丝滑流式输出</span><button class="close" data-act="close">&times;</button></div>' +
      '<div class="row"><span>启用</span><input type="checkbox" data-act="enabled"></div>' +
      '<div class="row"><span>平滑节奏</span><span class="seg">' +
      '<button data-pace="realtime">实时</button><button data-pace="balanced">均衡</button><button data-pace="silky">丝滑</button>' +
      '</span></div>' +
      '<div class="row"><span>渐入效果</span><input type="checkbox" data-act="fade"></div>' +
      '<div class="row"><span>思考（输出中）</span><span class="seg">' +
      '<button data-think-run="expanded">展开</button><button data-think-run="collapsed">折叠</button>' +
      '</span></div>' +
      '<div class="row"><span>思考（完成后）</span><span class="seg">' +
      '<button data-think-settle="expanded">保持展开</button><button data-think-settle="collapsed">自动折叠</button>' +
      '</span></div>' +
      '<div class="row"><span>减弱动画</span><select data-act="motion">' +
      '<option value="auto">跟随系统</option><option value="force-smooth">强制平滑</option><option value="force-reduced">强制关闭</option>' +
      '</select></div>' +
      '<div class="hint">Alt+Shift+S 开关本面板 · 设置即时保存</div>' +
      '</div></div>'
    document.body.appendChild(panelHost)
    shadow.addEventListener('click', function (e) {
      var t = e.target
      if (!t || !t.getAttribute) return
      var act = t.getAttribute('data-act')
      var pace = t.getAttribute('data-pace')
      var thinkRun = t.getAttribute('data-think-run')
      var thinkSettle = t.getAttribute('data-think-settle')
      if (act === 'close') { togglePanel(); return }
      if (pace) { setSettings({ pace: pace }); return }
      if (thinkRun) { setSettings({ thinkRunning: thinkRun }); return }
      if (thinkSettle) { setSettings({ thinkSettled: thinkSettle }); return }
    })
    shadow.addEventListener('change', function (e) {
      var t = e.target
      if (!t || !t.getAttribute) return
      var act = t.getAttribute('data-act')
      if (act === 'enabled') setSettings({ enabled: t.checked })
      else if (act === 'fade') setSettings({ fade: t.checked })
      else if (act === 'motion') setSettings({ motion: t.value })
    })
    refreshPanel()
  }

  function refreshPanel() {
    if (!panelHost) return
    var s = panelHost.shadowRoot
    var en = s.querySelector('[data-act=enabled]')
    var fd = s.querySelector('[data-act=fade]')
    var mo = s.querySelector('[data-act=motion]')
    if (en) en.checked = settings.enabled
    if (fd) fd.checked = settings.fade
    if (mo) mo.value = settings.motion
    var btns = s.querySelectorAll('[data-pace]')
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('on', btns[i].getAttribute('data-pace') === settings.pace)
    }
    var run = s.querySelectorAll('[data-think-run]')
    for (var a = 0; a < run.length; a++) {
      run[a].classList.toggle('on', run[a].getAttribute('data-think-run') === settings.thinkRunning)
    }
    var settle = s.querySelectorAll('[data-think-settle]')
    for (var b = 0; b < settle.length; b++) {
      settle[b].classList.toggle('on', settle[b].getAttribute('data-think-settle') === settings.thinkSettled)
    }
  }

  function setSettings(patch) {
    settings = normalize(Object.assign({}, settings, patch))
    saveSettings()
    applySettings()
  }

  /* ---------- wiring ---------- */

  function installObserver() {
    if (observer) return
    observer = new MutationObserver(onMutations)
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class'],
    })
    document.addEventListener('click', function (e) {
      if (!e.isTrusted) return
      var t = e.target
      if (!t || !t.closest) return
      var head = t.closest('.think-head')
      if (!head) return
      var think = head.closest('.think')
      if (think) userThinks.add(think)
    }, true)
    try {
      var mq = window.matchMedia('(prefers-reduced-motion: reduce)')
      if (mq.addEventListener) mq.addEventListener('change', function () { applySettings() })
    } catch (e) {}
    document.addEventListener('keydown', function (e) {
      if (e.altKey && e.shiftKey && (e.key === 'S' || e.key === 's')) {
        e.preventDefault()
        togglePanel()
      }
    }, true)
    ensureFade()
    seedInitialScopes()
    document.addEventListener('DOMContentLoaded', seedInitialScopes, { once: true })
  }

  window.__kimiSmoothStream = {
    version: '2.1.0',
    get settings() { return Object.assign({}, settings) },
    set: setSettings,
    togglePanel: togglePanel,
    stats: function () {
      var out = { enabled: settings.enabled, pace: settings.pace, fade: settings.fade, activeScopes: animating.size, tracked: scopes.size, scopes: [] }
      animating.forEach(function (scope) {
        out.scopes.push({ total: scope.total, shown: scope.shown, backlog: scope.total - scope.shown, rate: Math.round(scope.lastRate || 0), win: fadeWindow(scope, performance.now()) })
      })
      return out
    },
  }

  if (document.documentElement) installObserver()
  else document.addEventListener('DOMContentLoaded', installObserver, { once: true })
})();
