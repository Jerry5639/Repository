(() => {
  'use strict';

  const DURATIONS = Object.freeze({ focus: 25 * 60, rest: 5 * 60 });
  const COPY = Object.freeze({
    focus: {
      stateIdle: '准备专注',
      stateRunning: '专注中',
      statePaused: '已暂停',
      stateDone: '已完成',
      primaryIdle: '开始这一刻',
      primaryPaused: '继续这一刻',
      primaryDone: '再来一刻',
      unit: 'FOCUS · 25 MIN'
    },
    rest: {
      stateIdle: '准备小憩',
      stateRunning: '小憩中',
      statePaused: '已暂停',
      stateDone: '已完成',
      primaryIdle: '歇一会儿',
      primaryPaused: '继续小憩',
      primaryDone: '再歇一会儿',
      unit: 'REST · 5 MIN'
    }
  });

  const RING_RADIUS = 88;
  const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
  const STORAGE_PREFIX = 'pineMoment.';
  const SESSION_KEY = `${STORAGE_PREFIX}timer.v1`;
  const PREFS_KEY = 'prefs.v1';
  const DAILY_KEY = 'daily.v1';
  const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

  const pad = (value) => String(value).padStart(2, '0');
  const dateKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const clampRemaining = (value, mode) => Math.min(DURATIONS[mode], Math.max(0, Math.round(value)));

  // chrome.storage.local is used inside Edge. The localStorage path keeps the
  // page usable when it is opened directly as a local file during development.
  const store = {
    async get(key, fallback) {
      const area = globalThis.chrome?.storage?.local;
      if (area) {
        try {
          const data = await area.get(key);
          return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : fallback;
        } catch {
          return fallback;
        }
      }
      try {
        const raw = globalThis.localStorage?.getItem(STORAGE_PREFIX + key);
        return raw === null || raw === undefined ? fallback : JSON.parse(raw);
      } catch {
        return fallback;
      }
    },
    async set(key, value) {
      const area = globalThis.chrome?.storage?.local;
      if (area) {
        try {
          await area.set({ [key]: value });
          return;
        } catch {
          // Fall through to localStorage if extension storage is unavailable.
        }
      }
      try {
        globalThis.localStorage?.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
      } catch {
        // Stats and preferences are conveniences; timing must never depend on them.
      }
    }
  };

  const els = {
    card: document.getElementById('timerCard'),
    greeting: document.getElementById('greeting'),
    dateLabel: document.getElementById('dateLabel'),
    dayOfYear: document.getElementById('dayOfYear'),
    clock: document.getElementById('clock'),
    whisperA: document.getElementById('whisperA'),
    whisperB: document.getElementById('whisperB'),
    soundBtn: document.getElementById('soundBtn'),
    modeBtns: Array.from(document.querySelectorAll('.mode-btn')),
    ringProgress: document.getElementById('ringProgress'),
    ringMarker: document.getElementById('ringMarker'),
    dialState: document.getElementById('dialState'),
    timeLeft: document.getElementById('timeLeft'),
    dialUnit: document.getElementById('dialUnit'),
    primaryBtn: document.getElementById('primaryBtn'),
    resetBtn: document.getElementById('resetBtn'),
    statSessions: document.getElementById('statSessions'),
    statMinutes: document.getElementById('statMinutes'),
    toast: document.getElementById('toast')
  };

  let timer = {
    mode: 'focus',
    status: 'idle',
    remaining: DURATIONS.focus,
    endAt: null
  };
  let soundOn = true;
  let audioCtx = null;
  let toastTimer = 0;
  let pendingRestore = false;
  let currentDayKey = dateKey(new Date());

  function formatTime(totalSeconds) {
    const seconds = Math.max(0, Math.round(totalSeconds));
    return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
  }

  function dayOfYear(date) {
    const today = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    const start = Date.UTC(date.getFullYear(), 0, 0);
    return Math.floor((today - start) / 86400000);
  }

  function renderDate(date) {
    const hour = date.getHours();
    let greeting;
    let whisper;

    if (hour >= 5 && hour < 9) {
      greeting = '早上好';
      whisper = ['晨雾还没散，', '先不急着赶路。'];
    } else if (hour >= 9 && hour < 12) {
      greeting = '上午好';
      whisper = ['日光落在松针上，', '把步子放慢一点。'];
    } else if (hour >= 12 && hour < 14) {
      greeting = '午间好';
      whisper = ['日影移到窗边，', '歇一歇再往前走。'];
    } else if (hour >= 14 && hour < 18) {
      greeting = '下午好';
      whisper = ['风从松针间经过，', '带走一点白日的喧响。'];
    } else if (hour >= 18 && hour < 23) {
      greeting = '晚上好';
      whisper = ['暮色把松林染深，', '灯还为你亮着。'];
    } else {
      greeting = '夜深了';
      whisper = ['松月无声，', '夜也有它的节奏。'];
    }

    els.greeting.textContent = greeting;
    els.dateLabel.textContent = `${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAYS[date.getDay()]}`;
    els.dayOfYear.textContent = String(dayOfYear(date));
    els.whisperA.textContent = whisper[0];
    els.whisperB.textContent = whisper[1];
  }

  function refreshClock(now) {
    const text = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    if (els.clock.textContent !== text) {
      els.clock.textContent = text;
      els.clock.dateTime = now.toISOString();
    }

    const key = dateKey(now);
    if (key !== currentDayKey) {
      currentDayKey = key;
      renderDate(now);
      loadDaily();
    }
  }

  function renderStats(daily) {
    els.statSessions.textContent = String(daily?.sessions ?? 0);
    els.statMinutes.textContent = String(daily?.minutes ?? 0);
  }

  async function loadDaily() {
    const wantedDay = currentDayKey;
    const daily = await store.get(DAILY_KEY, null);
    if (wantedDay !== currentDayKey) return;
    if (daily && daily.date === wantedDay) {
      renderStats(daily);
    } else {
      renderStats(null);
    }
  }

  async function addFocusSession() {
    const today = dateKey(new Date());
    const saved = await store.get(DAILY_KEY, null);
    const base = saved && saved.date === today ? saved : { date: today, sessions: 0, minutes: 0 };
    const next = {
      date: today,
      sessions: Math.max(0, Number(base.sessions) || 0) + 1,
      minutes: Math.max(0, Number(base.minutes) || 0) + DURATIONS.focus / 60
    };
    await store.set(DAILY_KEY, next);
    if (currentDayKey === today) renderStats(next);
  }

  function saveTimer() {
    try {
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(timer));
    } catch {
      // Per-tab persistence is optional; the timer still runs in memory.
    }
  }

  function restoreTimer() {
    let saved = null;
    try {
      saved = JSON.parse(window.sessionStorage.getItem(SESSION_KEY) || 'null');
    } catch {
      saved = null;
    }
    if (!saved || !DURATIONS[saved.mode]) return { expired: false };

    const mode = saved.mode;
    const status = ['idle', 'paused', 'running', 'done'].includes(saved.status) ? saved.status : 'idle';
    let remaining = Number.isFinite(saved.remaining) ? clampRemaining(saved.remaining, mode) : DURATIONS[mode];
    let endAt = Number.isFinite(saved.endAt) ? saved.endAt : null;

    timer = { mode, status, remaining, endAt };

    if (status === 'running') {
      if (endAt === null) {
        timer.status = 'paused';
      } else if (endAt <= Date.now()) {
        return { expired: true };
      } else {
        timer.remaining = Math.max(1, Math.ceil((endAt - Date.now()) / 1000));
      }
    } else if (status === 'done') {
      timer.remaining = 0;
      timer.endAt = null;
    } else if (status === 'idle') {
      timer.remaining = DURATIONS[mode];
      timer.endAt = null;
    } else {
      timer.endAt = null;
    }

    return { expired: false };
  }

  function updateDocumentTitle() {
    if (timer.status === 'running') {
      document.title = `${formatTime(timer.remaining)} · 松间`;
    } else if (timer.status === 'done') {
      document.title = '✓ 这一刻完成了 · 松间';
    } else if (timer.status === 'paused' && timer.remaining < DURATIONS[timer.mode]) {
      document.title = '已暂停 · 松间';
    } else {
      document.title = '松间 · 一刻';
    }
  }

  function renderTimer() {
    const meta = COPY[timer.mode];
    const full = DURATIONS[timer.mode];
    const seconds = timer.status === 'done' ? 0 : timer.remaining;
    const fraction = Math.max(0, Math.min(1, seconds / full));

    els.card.dataset.mode = timer.mode;
    els.card.dataset.status = timer.status;
    els.modeBtns.forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.mode === timer.mode));
    });

    els.timeLeft.textContent = formatTime(seconds);
    els.dialUnit.textContent = meta.unit;

    if (timer.status === 'running') {
      els.dialState.textContent = meta.stateRunning;
      els.primaryBtn.textContent = '暂停一下';
    } else if (timer.status === 'paused') {
      els.dialState.textContent = meta.statePaused;
      els.primaryBtn.textContent = meta.primaryPaused;
    } else if (timer.status === 'done') {
      els.dialState.textContent = meta.stateDone;
      els.primaryBtn.textContent = meta.primaryDone;
    } else {
      els.dialState.textContent = meta.stateIdle;
      els.primaryBtn.textContent = meta.primaryIdle;
    }

    els.ringProgress.style.strokeDasharray = `${RING_LENGTH} ${RING_LENGTH}`;
    els.ringProgress.style.strokeDashoffset = String(RING_LENGTH * (1 - fraction));
    els.ringProgress.style.opacity = fraction > 0 ? '1' : '0';
    els.ringMarker.setAttribute('transform', `rotate(${fraction * 360} 100 100)`);
    updateDocumentTitle();
  }

  function renderSound() {
    els.soundBtn.setAttribute('aria-pressed', String(soundOn));
    els.soundBtn.setAttribute('aria-label', soundOn ? '关闭完成提示音' : '开启完成提示音');
    els.soundBtn.title = soundOn ? '完成提示音：开' : '完成提示音：关';
  }

  function prepareAudio() {
    if (!soundOn) return null;
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return null;
    try {
      if (!audioCtx) audioCtx = new AudioCtor();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      return audioCtx;
    } catch {
      return null;
    }
  }

  function playChime(mode) {
    if (!soundOn || !audioCtx || audioCtx.state !== 'running') return;
    try {
      const now = audioCtx.currentTime;
      const notes = mode === 'focus'
        ? [[523.25, 0, 1.5], [659.25, 0.24, 1.5], [783.99, 0.48, 2.1]]
        : [[659.25, 0, 1.3], [523.25, 0.32, 1.7]];

      notes.forEach(([frequency, delay, length]) => {
        const oscillator = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(frequency, now + delay);
        gain.gain.setValueAtTime(0.0001, now + delay);
        gain.gain.exponentialRampToValueAtTime(0.1, now + delay + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + length);
        oscillator.connect(gain);
        gain.connect(audioCtx.destination);
        oscillator.start(now + delay);
        oscillator.stop(now + delay + length + 0.05);
      });
    } catch {
      // A failed chime must not affect timing or stats.
    }
  }

  function showToast(message, duration = 4200) {
    window.clearTimeout(toastTimer);
    els.toast.textContent = message;
    els.toast.classList.add('is-visible');
    toastTimer = window.setTimeout(() => {
      els.toast.classList.remove('is-visible');
    }, duration);
  }

  function startTimer() {
    if (timer.status === 'running') return;
    if (timer.status === 'done' || timer.remaining <= 0) {
      timer.remaining = DURATIONS[timer.mode];
    }
    timer.status = 'running';
    timer.endAt = Date.now() + timer.remaining * 1000;
    if (soundOn) prepareAudio();
    saveTimer();
    renderTimer();
  }

  function pauseTimer() {
    if (timer.status !== 'running') return;
    timer.remaining = Math.max(0, Math.ceil((timer.endAt - Date.now()) / 1000));
    timer.endAt = null;
    if (timer.remaining <= 0) {
      finishTimer({ restored: pendingRestore });
      return;
    }
    timer.status = 'paused';
    saveTimer();
    renderTimer();
  }

  function toggleTimer() {
    if (timer.status === 'running') pauseTimer();
    else startTimer();
  }

  function resetTimer() {
    pendingRestore = false;
    timer = {
      mode: timer.mode,
      status: 'idle',
      remaining: DURATIONS[timer.mode],
      endAt: null
    };
    saveTimer();
    renderTimer();
  }

  function switchMode(mode) {
    if (!DURATIONS[mode] || mode === timer.mode) return;
    pendingRestore = false;
    timer = {
      mode,
      status: 'idle',
      remaining: DURATIONS[mode],
      endAt: null
    };
    saveTimer();
    renderTimer();
  }

  async function finishTimer({ restored = false } = {}) {
    if (timer.status === 'done') return;
    pendingRestore = false;
    const finishedMode = timer.mode;

    timer.status = 'done';
    timer.remaining = 0;
    timer.endAt = null;
    saveTimer();
    renderTimer();

    if (finishedMode === 'focus') {
      await addFocusSession();
      showToast(restored ? '上一刻专注已完成，林间记下了。' : '这一刻完成了。去窗边透透气吧。', 5200);
      playChime('focus');
    } else {
      showToast(restored ? '上一场小憩结束了，慢慢回来。' : '小憩结束，风正好。', 4200);
      playChime('rest');
    }
  }

  function tickTimer() {
    if (timer.status !== 'running' || timer.endAt === null) return;
    const remaining = Math.max(0, Math.ceil((timer.endAt - Date.now()) / 1000));
    if (remaining !== timer.remaining) {
      timer.remaining = remaining;
      saveTimer();
      renderTimer();
    }
    if (timer.endAt <= Date.now()) {
      finishTimer({ restored: pendingRestore });
    }
  }

  function heartbeat() {
    const now = new Date();
    refreshClock(now);
    tickTimer();
  }

  async function loadPreferences() {
    const prefs = await store.get(PREFS_KEY, null);
    soundOn = !prefs || prefs.soundOn !== false;
    renderSound();
  }

  async function toggleSound() {
    soundOn = !soundOn;
    if (soundOn) prepareAudio();
    await store.set(PREFS_KEY, { soundOn });
    renderSound();
    showToast(soundOn ? '提示音已开启。' : '提示音已关闭，安静进行。', 2200);
  }

  function isInteractiveTarget(target) {
    return target instanceof Element &&
      Boolean(target.closest('button, a, input, textarea, select, [contenteditable="true"], [role="button"]'));
  }

  function bindEvents() {
    els.primaryBtn.addEventListener('click', toggleTimer);
    els.resetBtn.addEventListener('click', resetTimer);
    els.soundBtn.addEventListener('click', toggleSound);
    els.modeBtns.forEach((button) => {
      button.addEventListener('click', () => switchMode(button.dataset.mode));
    });

    document.addEventListener('pointerdown', () => {
      if (soundOn) prepareAudio();
    }, { passive: true });

    document.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isInteractiveTarget(event.target)) return;

      if (event.code === 'Space') {
        event.preventDefault();
        toggleTimer();
      } else if (!event.shiftKey && event.key.toLowerCase() === 'r') {
        resetTimer();
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) heartbeat();
    });
    window.addEventListener('pageshow', heartbeat);
    window.addEventListener('pagehide', saveTimer);
  }

  async function init() {
    bindEvents();

    const now = new Date();
    currentDayKey = dateKey(now);
    renderDate(now);
    refreshClock(now);

    const restored = restoreTimer();
    pendingRestore = restored.expired;
    renderTimer();

    await loadPreferences();
    await loadDaily();

    if (restored.expired) {
      await finishTimer({ restored: true });
    }

    window.setInterval(heartbeat, 250);
  }

  init().catch((error) => {
    console.error('松间初始化失败', error);
  });
})();
