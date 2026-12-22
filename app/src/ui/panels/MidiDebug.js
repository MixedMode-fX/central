// The MIDI debug panel: every port this browser can see, and every byte that
// crosses them (runtime/midilog.js). For when "connect" says no module
// answered and the question is whether the browser sees the module at all.
//
// The ports and the log are painted rather than rebuilt (services/render.js),
// but on the log's own change rather than the module's frames: this panel is
// for when nothing works, and that includes the module in the page not
// running. A port coming or going, or a message, is a line in the log, so its
// sequence number is the one thing to compare.

import { el } from '../dom.js';
import { Panel, Hint, Row } from '../components/Panel.js';
import { Switch } from '../components/Switch.js';
import { IconButton } from '../components/IconButton.js';
import { hex } from '../../runtime/midilog.js';
import './MidiDebug.css';

const SHOWN = 200;
const PAINT_MS = 150;
const ARROWS = { in: '←', out: '→', note: '·' };

export function MidiDebugPanel(app) {
  const debug = app.midiDebug;
  const log = debug.log;
  const title = 'MIDI debug';
  if (!debug.access) {
    return Panel(title,
      Row(el('button', { onclick: () => debug.open() }, 'list MIDI devices')),
      Hint('asks the browser for MIDI, then lists every port and logs what crosses them'),
      LogView(app));
  }

  return Panel(title,
    el('p', { class: 'hint' }, `SysEx ${log.sysex ? 'allowed' : 'refused: no module can answer without it'}`),
    PortsView(app),
    Row(
      Switch({ checked: log.listening, label: 'hear inputs',
               hint: 'listening opens every input, which no other program can then have on Windows',
               onChange: (on) => debug.listen(on) }),
      Switch({ checked: log.hidePolling, label: 'hide monitor polling',
               onChange: (on) => debug.hidePolling(on) })),
    Row(
      el('button', { onclick: () => debug.probe(), disabled: !debug.canProbe,
                     title: debug.connected ? 'not while a module is connected' : null },
         debug.probing ? 'asking…' : 'ask every port for a module'),
      IconButton({ icon: 'clear', label: 'clear the log', text: 'clear', class: 'ghost',
                   onclick: () => { debug.clear(); app.refreshLive(); } })),
    LogView(app));
}

function PortsView(app) {
  const log = app.midiDebug.log;
  const body = el('tbody');
  const table = el('div', { class: 'scroll-x' }, el('table', { class: 'list midi-ports' },
    el('thead', {}, el('tr', {}, ['', 'name', 'maker', 'state'].map((h) => el('th', {}, h)))), body));
  let seq = null;
  const paint = () => {
    if (seq === log.seq) return;
    seq = log.seq;
    const ports = log.ports();
    body.replaceChildren(...(ports.length ? ports.map((port) => el('tr', { class: port.state === 'disconnected' ? 'gone' : null },
      el('td', {}, port.type === 'input' ? 'in' : 'out'),
      el('td', {}, port.name),
      el('td', {}, port.manufacturer || '—'),
      el('td', {}, `${port.state}, ${port.connection}`)))
      : [el('tr', {}, el('td', { colspan: 4 }, 'the browser sees no MIDI ports'))]));
  };
  paint();
  follow(app, log, table, paint);
  return table;
}

function LogView(app) {
  const log = app.midiDebug.log;
  const lines = el('div', { class: 'midi-log' });
  const scroll = el('div', { class: 'midi-log-scroll' }, lines);
  const footer = el('p', { class: 'hint' });
  let seq = null;
  const paint = () => {
    if (seq === log.seq) return;
    seq = log.seq;
    footer.textContent = log.hidden ? `${log.hidden} monitor messages hidden` : '';
    if (!log.entries.length) { lines.replaceChildren(Hint('nothing yet')); return; }
    const following = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 24;
    lines.replaceChildren(...log.entries.slice(-SHOWN).map(Line));
    if (following) scroll.scrollTop = scroll.scrollHeight;
  };
  const view = el('div', {}, scroll, footer);
  paint();
  follow(app, log, view, paint);
  return view;
}

// Repaint at most every PAINT_MS while the log changes - there is no reading
// a list rebuilt under the eye any faster - and stop once the page has been
// rebuilt without this element.
function follow(app, log, node, paint) {
  app.live.onMount(() => {
    let timer = null;
    const changed = () => {
      if (!node.isConnected) { log.removeEventListener('change', changed); return; }
      timer ??= setTimeout(() => { timer = null; if (node.isConnected) paint(); }, PAINT_MS);
    };
    log.addEventListener('change', changed);
  });
}

function Line(entry) {
  const time = el('span', { class: 'midi-log-time' }, `${(entry.t / 1000).toFixed(3)}`);
  const arrow = el('span', { class: 'midi-log-dir' }, ARROWS[entry.direction]);
  if (entry.direction === 'note') {
    return el('div', { class: 'midi-log-line note' }, time, arrow, el('span', { class: 'midi-log-what' }, entry.text));
  }
  return el('div', { class: `midi-log-line ${entry.error ? 'error' : ''}` },
    time, arrow,
    el('span', { class: 'midi-log-what' }, `${entry.what}${entry.error ? ` — ${entry.error}` : ''}`),
    el('span', { class: 'midi-log-port' }, entry.port),
    el('code', { class: 'midi-log-bytes' }, hex(entry.bytes)));
}
