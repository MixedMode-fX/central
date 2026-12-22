// Every byte that crosses this computer's MIDI ports, and every port there is:
// what to look at when a module will not answer.
//
// It sits on the one access the app asks for (`webmidi.access()`), so nothing
// else has to know it is there. Outputs are wrapped where they are - each
// port's own `send` - so a message is logged whoever sent it: the protocol,
// discovery, a cable routed to a synth. Inputs are heard with
// `addEventListener`, never `onmidimessage`, which is a single slot that the
// transport and the controller already own.
//
// Hearing an input opens it, and on Windows an open port is one no other
// program can have. So inputs are only heard while `listening` is on, which
// the debug panel turns on; what goes out, and the ports coming and going,
// are logged from the moment access is granted.

import * as P from '../protocol/generated.js';

export const LOG_LIMIT = 500;

const COMMANDS = new Map(Object.entries(P.SysexCommand).map(([name, value]) => [value, name.replace(/^SYSEX_/, '')]));

const CHANNEL_TYPES = {
  0x80: 'note off', 0x90: 'note on', 0xa0: 'poly pressure', 0xb0: 'CC',
  0xc0: 'program', 0xd0: 'pressure', 0xe0: 'pitch bend',
};
const SYSTEM_TYPES = {
  0xf1: 'MTC', 0xf2: 'song position', 0xf3: 'song select', 0xf6: 'tune request',
  0xf8: 'clock', 0xfa: 'start', 0xfb: 'continue', 0xfc: 'stop', 0xfe: 'active sensing', 0xff: 'reset',
};

export const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ');

// What a message is, in a few words. SysEx says whose it is: an identity
// request or reply, one of this protocol's commands by name, or someone
// else's.
export function describe(bytes) {
  const status = bytes[0];
  if (status === 0xf0) {
    if (bytes[1] === P.SYSEX_UNIVERSAL_NON_REALTIME && bytes[3] === P.SYSEX_GENERAL_INFORMATION) {
      if (bytes[4] === P.SYSEX_IDENTITY_REQUEST) return 'identity request';
      if (bytes[4] === P.SYSEX_IDENTITY_REPLY) {
        return bytes[5] === P.SYSEX_MANUFACTURER ? 'identity reply (this module)' : 'identity reply (someone else)';
      }
    }
    // A NAK carries the version of the module that sent it and why: a
    // module flashed with an older protocol than the app's says so on every
    // reply, and in hex that is easy to read past.
    if (bytes[1] === P.SYSEX_MANUFACTURER && bytes[3] === P.SysexCommand.SYSEX_NAK) {
      const why = (P.SysexErrorName[bytes[5]] ?? `error ${bytes[5]}`).replace(/^SYSEX_ERR_/, '');
      return bytes[4] === P.SYSEX_PROTOCOL_VERSION ? `NAK ${why}`
        : `NAK ${why} - module speaks protocol ${bytes[4]}, app ${P.SYSEX_PROTOCOL_VERSION}: flash the firmware`;
    }
    if (bytes[1] === P.SYSEX_MANUFACTURER) return `SysEx ${COMMANDS.get(bytes[3]) ?? `0x${bytes[3]?.toString(16)}`}`;
    return `SysEx (${bytes.length} bytes)`;
  }
  if (status >= 0xf0) return SYSTEM_TYPES[status] ?? `0x${status.toString(16)}`;
  const type = CHANNEL_TYPES[status & 0xf0];
  return type ? `${type} ch ${(status & 0x0f) + 1}` : 'running status';
}

// The protocol's polling: a monitor request and its frame, once per animation
// frame, which would push everything else out of the log in a second.
export const isPolling = (bytes) => bytes[0] === 0xf0 && bytes[1] === P.SYSEX_MANUFACTURER
  && (bytes[3] === P.SysexCommand.SYSEX_MONITOR_REQUEST || bytes[3] === P.SysexCommand.SYSEX_MONITOR);

export class MidiLog extends EventTarget {
  constructor({ limit = LOG_LIMIT, now = () => performance.now() } = {}) {
    super();
    this.limit = limit;
    this.now = now;
    this.entries = [];
    // What changes when something is added, for a painter to compare: the
    // ring's length stops changing once it is full.
    this.seq = 0;
    this.access = null;
    this.sysex = null;
    this.listening = false;
    this.hidePolling = true;
    this.hidden = 0;
    this.heard = new Map();       // input -> its listener
    this.wrapped = new WeakSet(); // outputs whose send is already ours
  }

  attach(access) {
    if (this.access === access) return;
    this.access = access;
    this.sysex = access.sysexEnabled ?? null;
    this.note(`MIDI access granted, SysEx ${this.sysex ? 'allowed' : 'REFUSED - no module can be found or talked to'}`);
    const ports = this.ports();
    // Chrome's WinRT backend (chrome://flags/#use-winrt-midi-api) has been
    // seen to list nothing at all where WinMM lists the module.
    this.note(ports.length ? `${access.inputs.size} inputs, ${access.outputs.size} outputs`
      : 'no ports at all - in Chrome on Windows, try turning chrome://flags/#use-winrt-midi-api off');
    for (const port of ports) this.tap(port);
    access.addEventListener('statechange', (event) => {
      const port = event.port;
      this.note(`${port.type} "${port.name}" is ${port.state}, ${port.connection}`);
      this.tap(port);
    });
  }

  ports() {
    if (!this.access) return [];
    return [...this.access.inputs.values(), ...this.access.outputs.values()];
  }

  tap(port) {
    if (port.type === 'output') {
      if (this.wrapped.has(port)) return;
      this.wrapped.add(port);
      const send = port.send.bind(port);
      port.send = (data, timestamp) => {
        try {
          send(data, timestamp);
        } catch (error) {
          this.add('out', port, data, `refused: ${error.message}`);
          throw error;
        }
        this.add('out', port, data);
      };
    } else if (this.listening && port.state !== 'disconnected' && !this.heard.has(port)) {
      const hear = (event) => this.add('in', port, event.data);
      this.heard.set(port, hear);
      port.addEventListener('midimessage', hear);
    }
  }

  listen(on) {
    this.listening = on;
    if (on) for (const port of this.ports()) this.tap(port);
    else {
      for (const [port, hear] of this.heard) port.removeEventListener('midimessage', hear);
      this.heard.clear();
    }
    this.note(on ? 'listening to every input' : 'stopped listening to inputs');
  }

  setHidePolling(on) { this.hidePolling = on; this.hidden = 0; this.changed(); }

  add(direction, port, data, error = null) {
    const bytes = Uint8Array.from(data);
    if (this.hidePolling && !error && isPolling(bytes)) { this.hidden++; return; }
    this.push({ direction, port: port.name, bytes, what: describe(bytes), error });
  }

  // A line of what happened rather than what was sent: a port refused, a
  // reply waited for and not heard.
  note(text) { this.push({ direction: 'note', text }); }

  push(entry) {
    this.entries.push({ t: this.now(), ...entry });
    if (this.entries.length > this.limit) this.entries.shift();
    this.changed();
  }

  clear() { this.entries.length = 0; this.hidden = 0; this.changed(); }

  changed() {
    this.seq++;
    this.dispatchEvent(new Event('change'));
  }
}

// One for the page, like the access it watches.
export const midiLog = new MidiLog();
