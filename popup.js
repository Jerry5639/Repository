(() => {
  'use strict';

  const STORAGE_PREFIX = 'pineMoment.';
  const DAILY_KEY = 'daily.v1';
  const pad = (value) => String(value).padStart(2, '0');
  const dateKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

  async function readDaily() {
    const area = globalThis.chrome?.storage?.local;
    if (area) {
      try {
        const data = await area.get(DAILY_KEY);
        return data[DAILY_KEY] ?? null;
      } catch {
        return null;
      }
    }
    try {
      const raw = globalThis.localStorage?.getItem(STORAGE_PREFIX + DAILY_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function openPineMoment() {
    if (globalThis.chrome?.tabs?.create && globalThis.chrome?.runtime?.getURL) {
      globalThis.chrome.tabs.create({ url: globalThis.chrome.runtime.getURL('newtab.html') });
      window.close();
      return;
    }
    window.open('newtab.html', '_blank', 'noopener');
  }

  async function init() {
    const daily = await readDaily();
    const today = dateKey(new Date());
    const valid = daily && daily.date === today ? daily : null;
    document.getElementById('sessions').textContent = String(Math.max(0, Number(valid?.sessions) || 0));
    document.getElementById('minutes').textContent = String(Math.max(0, Number(valid?.minutes) || 0));
    document.getElementById('openBtn').addEventListener('click', openPineMoment);
  }

  init().catch((error) => {
    console.error('松间弹窗初始化失败', error);
  });
})();
