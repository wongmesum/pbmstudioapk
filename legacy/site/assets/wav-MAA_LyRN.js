export async function blobToWav16(blob) {
  const context = new AudioContext();
  try {
    const audio = await context.decodeAudioData(await blob.arrayBuffer());
    const channels = audio.numberOfChannels;
    const bytes = audio.length * channels * 2;
    if (bytes > 0xffffffff - 36) throw new Error('Audio terlalu besar untuk WAV');
    const buffer = new ArrayBuffer(44 + bytes);
    const view = new DataView(buffer);
    const write = (offset, text) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
    write(0, 'RIFF'); view.setUint32(4, 36 + bytes, true); write(8, 'WAVE');
    write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
    view.setUint16(22, channels, true); view.setUint32(24, audio.sampleRate, true);
    view.setUint32(28, audio.sampleRate * channels * 2, true); view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, bytes, true);
    const samples = Array.from({ length: channels }, (_, i) => audio.getChannelData(i));
    let offset = 44;
    for (let frame = 0; frame < audio.length; frame++) for (let channel = 0; channel < channels; channel++) {
      const value = Math.max(-1, Math.min(1, samples[channel][frame]));
      view.setInt16(offset, value < 0 ? value * 32768 : value * 32767, true); offset += 2;
    }
    return new Blob([buffer], { type: 'audio/wav' });
  } finally { await context.close(); }
}
