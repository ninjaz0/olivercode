// Runs in an AudioWorklet, isolated from the React render loop. The context
// resamples to 16 kHz and downmixes to one channel before delivery here.
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

class PCM extends AudioWorkletProcessor {
  private data = new DataView(new ArrayBuffer(6400));
  private offset = 0;
  private closed = false;
  constructor() {
    super();
    this.port.onmessage = () => {
      this.closed = true;
      if (this.offset) this.send();
      this.port.postMessage(null);
    };
  }
  private send() {
    const bytes = this.data.buffer.slice(0, this.offset);
    this.port.postMessage(bytes, [bytes]);
    this.offset = 0;
  }
  process(inputs: Float32Array[][]) {
    if (this.closed) return false;
    const mono = inputs[0]?.[0];
    if (mono)
      for (const value of mono) {
        this.data.setInt16(this.offset, Math.round(Math.max(-1, Math.min(1, value)) * 32767), true);
        this.offset += 2;
        if (this.offset === this.data.byteLength) this.send();
      }
    return true;
  }
}
registerProcessor("voice-pcm", PCM);
