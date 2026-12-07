import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import * as mock from './sdk.mock.mjs';
import * as flow from '../desktop/plugin.js?session-step-test';

const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', { url: 'http://localhost' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, KeyboardEvent: dom.window.KeyboardEvent, IS_REACT_ACT_ENVIRONMENT: true });
const { createRoot } = await import('react-dom/client');
const h = React.createElement;
let root, controller;
const tick = async () => act(async () => new Promise(resolve => setTimeout(resolve, 0)));
async function render(tree) {
	root ||= createRoot(document.getElementById('app'));
	await act(async () => root.render(tree));
}
afterEach(async () => {
	if (root) await act(async () => root.unmount()); root = null;
	controller?.dispose(); controller = null; mock.reset();
});

const keybind = id => mock.control.contributions.find(c => c.area === 'keybinds' && c.data?.id === id)?.data;
const lastOpen = () => mock.calls.filter(call => call[0] === 'open').at(-1)?.[1];
const stepRows = order => order.map((id, index) => ({ id, title: id, message_count: 2, last_active: 100 * (order.length - index) }));

async function mountSteps() {
	mock.control.rows = [
		{ id: 'step-a', title: 'Step A', message_count: 2, last_active: 300 },
		{ id: 'step-b', title: 'Step B', message_count: 2, last_active: 200 },
		{ id: 'step-c', title: 'Step C', message_count: 2, last_active: 100 }
	];
	mock.control.extra = []; mock.control.live = []; mock.control.metadata = { version: 1, sessions: {} };
	mock.host.state.focusedStoredSessionId.set('step-b');
	controller = flow.createController(mock.ctx);
	flow.default.register(mock.ctx);
	await render(h(QueryClientProvider, { client: mock.queryClient }, h(flow.HermesT3Sidebar, { ctx: mock.ctx, controller })));
	await tick(); await tick();
}

test('contributes rebindable next/previous session actions with ⌘⌥ defaults', () => {
	flow.default.register(mock.ctx);
	const next = keybind('t3sidebar.nextSession'), prev = keybind('t3sidebar.prevSession');
	assert.equal(next.label, 'Next session (t3sidebar)');
	assert.deepEqual(next.defaults, ['mod+alt+down']);
	assert.equal(next.category, 'session');
	assert.equal(typeof next.run, 'function');
	assert.equal(prev.label, 'Previous session (t3sidebar)');
	assert.deepEqual(prev.defaults, ['mod+alt+up']);
});

test('sessionStepTarget walks the frozen order, wraps, skips missing rows, and enters at the edge for off-list anchors', () => {
	const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
	const order = ['a', 'b', 'c'];
	const byKey = new Map(rows.map(row => [row.id, row]));
	assert.equal(flow.sessionStepTarget(order, byKey, 'a', 1).id, 'b');
	assert.equal(flow.sessionStepTarget(order, byKey, 'c', 1).id, 'a');
	assert.equal(flow.sessionStepTarget(order, byKey, 'a', -1).id, 'c');
	assert.equal(flow.sessionStepTarget(order, byKey, 'missing', 1).id, 'a');
	assert.equal(flow.sessionStepTarget(order, byKey, 'missing', -1).id, 'c');
	assert.equal(flow.sessionStepTarget(order, new Map([['a', rows[0]], ['c', rows[2]]]), 'c', 1).id, 'a');
	assert.equal(flow.sessionStepTarget(['a'], new Map([['a', rows[0]]]), 'a', 1), null);
	assert.equal(flow.sessionStepTarget([], new Map(), null, 1), null);
});

test('the next action opens the adjacent session directly, wrapping at the ends', async () => {
	await mountSteps();
	await act(async () => keybind('t3sidebar.nextSession').run());
	await tick();
	assert.equal(lastOpen(), 'step-c');
	await act(async () => keybind('t3sidebar.nextSession').run());
	await tick();
	assert.equal(lastOpen(), 'step-a');
	await act(async () => keybind('t3sidebar.prevSession').run());
	await tick();
	assert.equal(lastOpen(), 'step-c');
});

test('a burst of steps marches the order it started from even as opening re-sorts the list', async () => {
	await mountSteps();
	await act(async () => keybind('t3sidebar.nextSession').run());
	await tick();
	assert.equal(lastOpen(), 'step-c');
	// The real app bumps an opened session's recency, re-sorting the shelves; the walk must hold its snapshot.
	mock.control.rows = stepRows(['step-c', 'step-a', 'step-b']);
	await act(async () => { await mock.queryClient.refetchQueries(); });
	await tick();
	await act(async () => keybind('t3sidebar.nextSession').run());
	await tick();
	assert.equal(lastOpen(), 'step-a');
	mock.control.rows = stepRows(['step-a', 'step-c', 'step-b']);
	await act(async () => { await mock.queryClient.refetchQueries(); });
	await tick();
	await act(async () => keybind('t3sidebar.nextSession').run());
	await tick();
	assert.equal(lastOpen(), 'step-b');
});

test('the walk keeps stepping when the focused session cannot be resolved to a row', async () => {
	await mountSteps();
	// The app's focus atom is a computed over the focused pane; the pane can end up unable to
	// resolve it back to a row (tile/main selection, cross-scope ids). The walk must not reset.
	mock.control.afterOpen = () => mock.host.state.focusedStoredSessionId.set('ghost-session');
	await act(async () => keybind('t3sidebar.nextSession').run());
	await tick();
	assert.equal(lastOpen(), 'step-c');
	await act(async () => keybind('t3sidebar.nextSession').run());
	await tick();
	assert.equal(lastOpen(), 'step-a');
	await act(async () => keybind('t3sidebar.nextSession').run());
	await tick();
	assert.equal(lastOpen(), 'step-b');
	mock.control.afterOpen = null;
});

test('a manual move re-anchors the walk on the newly focused session', async () => {
	await mountSteps();
	await act(async () => keybind('t3sidebar.nextSession').run());
	await tick();
	assert.equal(lastOpen(), 'step-c');
	mock.host.state.focusedStoredSessionId.set('step-a');
	await act(async () => keybind('t3sidebar.nextSession').run());
	await tick();
	assert.equal(lastOpen(), 'step-b');
});

test('modified arrows never move card focus; bare arrows still do', async () => {
	await mountSteps();
	const card = document.querySelector('[data-session-id="step-b"] .sf-open');
	assert.ok(card, 'the focused session renders a card');
	await act(async () => card.focus());
	await act(async () => card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, metaKey: true, bubbles: true })));
	assert.equal(document.activeElement?.closest('[data-session-id]')?.dataset.sessionId, 'step-b');
	await act(async () => card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
	assert.equal(document.activeElement?.closest('[data-session-id]')?.dataset.sessionId, 'step-c');
});
