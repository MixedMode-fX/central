// The MIDI debug panel's commands: what to reach for when a module will not
// show up. The log itself is runtime/midilog.js, which has been recording
// what goes out since access was granted; this asks for the access, turns
// listening to inputs on and off, and runs a discovery that only writes to
// the log, so it can be tried without replacing what is on screen.

import { access, discover, describeSupport, WebMidiTransport } from '../runtime/webmidi.js';
import { midiLog } from '../runtime/midilog.js';

export class MidiDebug {
  constructor({ render, session, log = midiLog, requestAccess = access, find = discover }) {
    this.render = render;
    this.session = session;
    this.log = log;
    this.requestAccess = requestAccess;
    this.find = find;
    this.probing = false;
  }

  get access() { return this.log.access; }

  async open() {
    const support = describeSupport();
    if (!support.ok) { this.log.note(support.reason); this.render(); return; }
    try {
      await this.requestAccess();
      if (!this.log.listening) this.log.listen(true);
    } catch {
      // access() has written why to the log.
    }
    this.render();
  }

  listen(on) { this.log.listen(on); this.render(); }

  hidePolling(on) { this.log.setHidePolling(on); this.render(); }

  clear() { this.log.clear(); }

  // Not while a module is connected: discovery borrows every input for as
  // long as it waits, and the replies the connection is waiting for would
  // be its.
  get connected() { return this.session.device?.transport instanceof WebMidiTransport; }

  get canProbe() { return Boolean(this.access) && !this.probing && !this.connected; }

  async probe() {
    if (!this.canProbe) return;
    this.probing = true;
    this.render();
    try {
      await this.find(this.access);
    } finally {
      this.probing = false;
      this.render();
    }
  }
}
