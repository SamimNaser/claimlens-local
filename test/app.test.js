const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const ClaimLensEngine = require('../engine.js');

// Run the actual page script with minimal DOM and storage stand-ins. The engine
// is real; no browser dependency or external network is required by npm test.
function loadApp({ writeFails = false, readFails = false, initialTheme = null, prefersDark = false, initialHash = '' } = {}) {
  const elements = new Map();
  const storage = new Map();
  if (initialTheme !== null) storage.set('claimlens-local-theme', initialTheme);
  const copied = [];
  let mediaListener = null;
  let hashListener = null;
  const location = { hash: initialHash };
  const historyEntries = [initialHash];
  const history = {
    pushState(_state, _title, url) {
      location.hash = url;
      historyEntries.push(url);
    },
    replaceState(_state, _title, url) {
      location.hash = url;
      historyEntries[historyEntries.length - 1] = url;
    }
  };
  function element(selector) {
    if (!elements.has(selector)) {
      const classes = new Set();
      elements.set(selector, {
        id: selector.slice(1), value: '', innerHTML: '', textContent: '', style: {}, listeners: {},
        classList: {
          add: name => classes.add(name), remove: name => classes.delete(name),
          contains: name => classes.has(name),
          toggle(name, force = !classes.has(name)) {
            if (force) classes.add(name); else classes.delete(name);
            return force;
          }
        },
        addEventListener(name, handler) { this.listeners[name] = handler; },
        querySelector: () => null,
        focus() { document.activeElement = this; },
        scrollIntoView() {}
      });
    }
    return elements.get(selector);
  }
  const document = {
    querySelector: element, getElementById: id => element('#' + id),
    querySelectorAll: selector => selector === '.view' ? ['#home', '#report', '#history', '#about'].map(element) : [],
    body: element('body')
  };
  element('#home').classList.add('active-view');
  const localStorage = {
    getItem(key) { if (readFails) throw new Error('Storage disabled'); return storage.get(key) ?? null; },
    setItem(key, value) { if (writeFails) throw new Error('QuotaExceededError'); storage.set(key, value); }
  };
  const context = vm.createContext({
    ClaimLensEngine, document, localStorage, location,
    history,
    window: {
      scrollTo() {},
      addEventListener(name, handler) { if (name === 'hashchange') hashListener = handler; },
      matchMedia: () => ({
        matches: prefersDark,
        addEventListener(name, handler) { if (name === 'change') mediaListener = handler; }
      })
    },
    navigator: { clipboard: { async writeText(value) { copied.push(value); } } },
    FormData: class { constructor(form) { return form.fields; } },
    clearTimeout() {}, setTimeout() {}, structuredClone, URL
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8'), context);
  return {
    element, document, storage, copied, location, historyEntries,
    triggerColorSchemeChange: matches => mediaListener?.({ matches }),
    navigateToHash(hash) {
      location.hash = hash;
      hashListener?.();
    }
  };
}

const example = 'The imaginary library opened a new reading room.';

function submitSource(app) {
  app.element('#claimsList').listeners.submit({
    preventDefault() {},
    target: {
      fields: Object.entries({ title: 'Sample source', url: '', relationship: 'supports', excerpt: '' }),
      closest: () => ({ dataset: { claim: '0' } })
    }
  });
}

for (const readFails of [false, true]) {
  test(`report opens, edits and copies when storage ${readFails ? 'is disabled' : 'is full'}`, async () => {
    const app = loadApp({ writeFails: true, readFails });
    app.element('#claimInput').value = example;
    app.element('#analyzeBtn').listeners.click();
    assert.equal(app.element('#report').classList.contains('active-view'), true);
    assert.match(app.element('#claimsList').innerHTML, /reading room/);
    assert.match(app.element('#toast').textContent, /not saved/i);

    submitSource(app);
    assert.match(app.element('#claimsList').innerHTML, /Sample source/);
    assert.match(app.element('#toast').textContent, /not saved/i);
    await app.element('#copyBtn').listeners.click();
    assert.match(app.copied[0], /Sample source/);
    assert.equal(app.storage.size, 0);

    assert.doesNotThrow(() => app.element('#themeBtn').listeners.click());
    assert.equal(app.document.body.classList.contains('dark'), true);
    assert.doesNotThrow(() => app.element('#themeBtn').listeners.click());
    assert.equal(app.document.body.classList.contains('dark'), false);
  });
}

test('healthy storage still saves new reports, edits and theme preference', () => {
  const app = loadApp();
  app.element('#claimInput').value = example;
  app.element('#analyzeBtn').listeners.click();
  const key = 'claimlens-local-history';
  assert.equal(JSON.parse(app.storage.get(key)).length, 1);
  submitSource(app);
  assert.equal(app.element('#toast').textContent, 'Source added');
  const saved = JSON.parse(app.storage.get(key));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].claims[0].evidence[0].title, 'Sample source');
  app.element('#themeBtn').listeners.click();
  assert.equal(app.storage.get('claimlens-local-theme'), 'dark');
});

for (const writeFails of [false, true]) {
  test(`claim actions restore focus when saving ${writeFails ? 'fails' : 'succeeds'}`, () => {
    const app = loadApp({ writeFails });
    app.element('#claimInput').value = example;
    app.element('#analyzeBtn').listeners.click();
    submitSource(app);

    function click(action, selector, message) {
      const button = { dataset: { action, source: '0' }, closest: () => ({ dataset: { claim: '0' } }) };
      app.document.activeElement = button;
      app.element('#toast').textContent = '';
      app.element('#claimsList').listeners.click({ target: { closest: () => button } });
      assert.equal(app.document.activeElement, app.element(selector));
      if (writeFails) assert.match(app.element('#toast').textContent, /not saved/i);
      else assert.equal(app.element('#toast').textContent, message);
    }

    click('remove-source', '[data-claim="0"] summary', 'Source removed');
    click('toggle-opinion', '[data-claim="0"] [data-action="toggle-opinion"]', '');
    click('remove-claim', '#claimsList .empty', 'Claim removed');
    assert.equal(app.document.activeElement.tabIndex, -1);
  });
}

test('follows prefers-color-scheme when no theme is saved, including when storage fails', () => {
  for (const readFails of [false, true]) {
    const darkApp = loadApp({ readFails, prefersDark: true });
    assert.equal(darkApp.document.body.classList.contains('dark'), true);

    const lightApp = loadApp({ readFails, prefersDark: false });
    assert.equal(lightApp.document.body.classList.contains('dark'), false);

    lightApp.triggerColorSchemeChange(true);
    assert.equal(lightApp.document.body.classList.contains('dark'), true);

    lightApp.element('#themeBtn').listeners.click();
    assert.equal(lightApp.document.body.classList.contains('dark'), false);
    lightApp.triggerColorSchemeChange(true);
    assert.equal(lightApp.document.body.classList.contains('dark'), false);
  }
});

test('saved theme choice always overrides prefers-color-scheme', () => {
  const lightSaved = loadApp({ initialTheme: 'light', prefersDark: true });
  assert.equal(lightSaved.document.body.classList.contains('dark'), false);

  const darkSaved = loadApp({ initialTheme: 'dark', prefersDark: false });
  assert.equal(darkSaved.document.body.classList.contains('dark'), true);
});

test('opening a report adds one history entry and hashchange opens the right page', () => {
  const app = loadApp();
  app.element('#claimInput').value = example;
  app.element('#analyzeBtn').listeners.click();
  assert.equal(app.historyEntries.length, 2);
  assert.match(app.historyEntries[1], /^#report=/);
  const reportHash = app.location.hash;

  app.navigateToHash('#about');
  assert.equal(app.element('#about').classList.contains('active-view'), true);
  assert.equal(app.historyEntries.length, 2);

  app.navigateToHash('#history');
  assert.equal(app.element('#history').classList.contains('active-view'), true);

  app.navigateToHash(reportHash);
  assert.equal(app.element('#report').classList.contains('active-view'), true);

  app.navigateToHash('');
  assert.equal(app.element('#home').classList.contains('active-view'), true);
});

test('missing report hash falls back to home and shows a clear message', () => {
  const app = loadApp({ initialHash: '#report=does-not-exist' });
  assert.equal(app.element('#home').classList.contains('active-view'), true);
  assert.equal(app.location.hash, '#home');
  assert.match(app.element('#toast').textContent, /no longer available/i);
});
