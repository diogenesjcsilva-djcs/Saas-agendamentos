import test, { after, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

let dom;
let Modal;
const mounted = [];

before(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost',
    pretendToBeVisual: true
  });

  Object.defineProperties(globalThis, {
    window: { configurable: true, value: dom.window },
    document: { configurable: true, value: dom.window.document },
    navigator: { configurable: true, value: dom.window.navigator },
    HTMLElement: { configurable: true, value: dom.window.HTMLElement },
    Element: { configurable: true, value: dom.window.Element },
    Node: { configurable: true, value: dom.window.Node },
    MutationObserver: { configurable: true, value: dom.window.MutationObserver },
    getComputedStyle: { configurable: true, value: dom.window.getComputedStyle.bind(dom.window) },
    requestAnimationFrame: { configurable: true, value: dom.window.requestAnimationFrame.bind(dom.window) },
    cancelAnimationFrame: { configurable: true, value: dom.window.cancelAnimationFrame.bind(dom.window) },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true, writable: true }
  });

  dom.window.matchMedia = dom.window.matchMedia || (() => ({
    matches: false,
    media: '',
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return false; }
  }));
  dom.window.scrollTo = () => {};
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get() {
      return this.hidden || this.style?.display === 'none' ? null : dom.window.document.body;
    }
  });

  ({ default: Modal } = await import('../../src/components/ui/Modal.tsx'));
});

afterEach(async () => {
  while (mounted.length) {
    const item = mounted.pop();
    await act(async () => item.root.unmount());
    item.host.remove();
    item.trigger.remove();
  }
});

after(() => {
  dom?.window.close();
});

async function renderModal({ role = 'dialog', onClose = () => {}, children, labelledBy = 'dialog-title', describedBy = 'dialog-description' } = {}) {
  const trigger = document.createElement('button');
  trigger.textContent = 'Abrir diálogo';
  document.body.append(trigger);
  trigger.focus();

  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  mounted.push({ root, host, trigger });

  await act(async () => {
    root.render(createElement(
      Modal,
      { open: true, onClose, role, labelledBy, describedBy },
      children
    ));
  });

  return { root, host, trigger };
}

function key(keyName, options = {}) {
  document.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: keyName,
    bubbles: true,
    cancelable: true,
    ...options
  }));
}

test('Modal exposes dialog semantics and moves focus into the first control', async () => {
  const { host } = await renderModal({ role: 'alertdialog', children: [
    createElement('h2', { id: 'dialog-title', key: 'title' }, 'Título do diálogo'),
    createElement('p', { id: 'dialog-description', key: 'description' }, 'Descrição do diálogo'),
    createElement('button', { type: 'button', key: 'first' }, 'Primeira ação'),
    createElement('button', { type: 'button', key: 'last' }, 'Última ação')
  ] });

  const dialog = host.querySelector('[role="alertdialog"]');
  assert.ok(dialog);
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.equal(dialog.getAttribute('aria-labelledby'), 'dialog-title');
  assert.equal(dialog.getAttribute('aria-describedby'), 'dialog-description');
  assert.equal(document.activeElement.textContent, 'Primeira ação');
});

test('Tab and Shift+Tab stay inside the dialog', async () => {
  const { host } = await renderModal({ children: [
    createElement('button', { type: 'button', key: 'first' }, 'Primeira ação'),
    createElement('button', { type: 'button', key: 'last' }, 'Última ação')
  ] });
  const buttons = host.querySelectorAll('[role="dialog"] button');
  const first = buttons[0];
  const last = buttons[1];

  last.focus();
  key('Tab');
  assert.equal(document.activeElement, first);

  first.focus();
  key('Tab', { shiftKey: true });
  assert.equal(document.activeElement, last);
});

test('Escape respects the caller guard while saving and backdrop clicks do not dismiss', async () => {
  let closeRequests = 0;
  let saving = true;
  const { host } = await renderModal({
    onClose: () => { if (!saving) closeRequests += 1; },
    children: createElement('button', { type: 'button' }, 'Continuar')
  });

  host.querySelector('.fixed.inset-0').dispatchEvent(new window.MouseEvent('click', {
    bubbles: true,
    cancelable: true
  }));
  assert.equal(closeRequests, 0);

  key('Escape');
  assert.equal(closeRequests, 0);

  saving = false;
  key('Escape');
  assert.equal(closeRequests, 1);
});

test('focus returns to the opener when the dialog unmounts', async () => {
  const { root, host, trigger } = await renderModal({
    children: createElement('button', { type: 'button' }, 'Confirmar')
  });

  await act(async () => root.unmount());
  assert.equal(document.activeElement, trigger);
  const index = mounted.findIndex(item => item.root === root);
  if (index >= 0) mounted.splice(index, 1);
  host.remove();
  trigger.remove();
});
