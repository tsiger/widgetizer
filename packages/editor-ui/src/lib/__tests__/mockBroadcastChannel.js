// Minimal in-memory BroadcastChannel that delivers to *other* same-name instances
// (never to the sender), mirroring the real spec closely enough to test cross-tab
// delivery within one process.
export class MockBroadcastChannel {
  static instances = [];
  constructor(name) {
    this.name = name;
    this.listeners = [];
    this.closed = false;
    MockBroadcastChannel.instances.push(this);
  }
  postMessage(data) {
    for (const inst of MockBroadcastChannel.instances) {
      if (inst === this || inst.closed || inst.name !== this.name) continue;
      for (const l of inst.listeners) l({ data });
    }
  }
  addEventListener(type, cb) {
    if (type === "message") this.listeners.push(cb);
  }
  removeEventListener(type, cb) {
    this.listeners = this.listeners.filter((x) => x !== cb);
  }
  close() {
    this.closed = true;
    MockBroadcastChannel.instances = MockBroadcastChannel.instances.filter((i) => i !== this);
  }
}
