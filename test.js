var A = require('./analysis.js').VoiceAnalysis;
var E = require('./effects.js').VoiceEffects;

var passed = 0, failed = 0;

function assert(condition, msg) {
  if (condition) { passed++; console.log('  PASS ' + msg); }
  else { failed++; console.error('  FAIL ' + msg); }
}

function approx(a, b, tol, msg) {
  tol = tol || 0.01;
  var ok = Math.abs(a - b) < tol;
  if (ok) { passed++; console.log('  PASS ' + msg + ' (' + a.toFixed(4) + ' ~ ' + b.toFixed(4) + ')'); }
  else { failed++; console.error('  FAIL ' + msg + ' (got ' + a.toFixed(4) + ', expected ' + b.toFixed(4) + ')'); }
}

function generateSine(freq, sampleRate, duration) {
  var n = Math.floor(sampleRate * duration);
  var buf = new Float32Array(n);
  for (var i = 0; i < n; i++) buf[i] = Math.sin(2 * Math.PI * freq * i / sampleRate);
  return buf;
}

function generateSineAmplitude(freq, sampleRate, duration, amplitude) {
  var n = Math.floor(sampleRate * duration);
  var buf = new Float32Array(n);
  for (var i = 0; i < n; i++) buf[i] = amplitude * Math.sin(2 * Math.PI * freq * i / sampleRate);
  return buf;
}

console.log('\n=== hzToNote ===');
(function() {
  var n = A.hzToNote(440);
  assert(n.name === 'A' && n.octave === 4, 'A4 = 440 Hz');

  n = A.hzToNote(261.63);
  assert(n.name === 'C' && n.octave === 4, 'C4 ~ 261.63 Hz');

  n = A.hzToNote(0);
  assert(n.name === '—', 'zero Hz returns dash');

  n = A.hzToNote(-10);
  assert(n.name === '—', 'negative Hz returns dash');

  n = A.hzToNote(880);
  assert(n.name === 'A' && n.octave === 5, 'A5 = 880 Hz');
})();

console.log('\n=== hzToMel ===');
(function() {
  approx(A.hzToMel(0), 0, 0.1, '0 Hz = 0 mel');
  approx(A.hzToMel(1000), 2595 * Math.log10(1 + 1000 / 700), 0.1, '1000 Hz mel conversion');
  assert(A.hzToMel(2000) > A.hzToMel(1000), 'mel is monotonic');
})();

console.log('\n=== detectPitch ===');
(function() {
  var sine200 = generateSine(200, 44100, 0.1);
  var pitch = A.detectPitch(sine200, 44100);
  approx(pitch, 200, 5, 'detects 200 Hz sine');

  var sine440 = generateSine(440, 44100, 0.1);
  pitch = A.detectPitch(sine440, 44100);
  approx(pitch, 440, 10, 'detects 440 Hz sine');

  var silence = new Float32Array(2048);
  pitch = A.detectPitch(silence, 44100);
  assert(pitch === 0, 'silence returns 0');

  var noise = new Float32Array(2048);
  for (var i = 0; i < noise.length; i++) noise[i] = (Math.random() - 0.5) * 0.005;
  pitch = A.detectPitch(noise, 44100);
  assert(pitch === 0, 'low-level noise returns 0');

  var sine150 = generateSine(150, 44100, 0.1);
  pitch = A.detectPitch(sine150, 44100);
  approx(pitch, 150, 5, 'detects 150 Hz sine');
})();

console.log('\n=== computeLPC ===');
(function() {
  var sine = generateSine(440, 44100, 0.05);
  var coeffs = A.computeLPC(sine, 10);
  assert(coeffs.length === 10, 'LPC returns correct order');
  assert(Math.abs(coeffs[0]) < 3, 'first LPC coeff reasonable');

  var zeros = new Float32Array(256);
  coeffs = A.computeLPC(zeros, 10);
  assert(coeffs[0] === 0, 'LPC of silence returns zeros');
})();

console.log('\n=== lpcToSpectrum ===');
(function() {
  var sine = generateSine(440, 44100, 0.05);
  var coeffs = A.computeLPC(sine, 12);
  var spec = A.lpcToSpectrum(coeffs, 256);
  assert(spec.length === 256, 'spectrum has correct length');

  var maxVal = 0, maxIdx = 0;
  for (var i = 0; i < spec.length; i++) {
    if (spec[i] > maxVal) { maxVal = spec[i]; maxIdx = i; }
  }
  var peakHz = maxIdx / 256 * 44100 / 2;
  assert(peakHz > 300 && peakHz < 600, 'LPC spectrum peak near 440 Hz (got ' + Math.round(peakHz) + ')');
})();

console.log('\n=== detectFormants ===');
(function() {
  var buf = new Float32Array(2048);
  for (var i = 0; i < buf.length; i++) {
    buf[i] = 0.5 * Math.sin(2 * Math.PI * 500 * i / 44100) +
             0.3 * Math.sin(2 * Math.PI * 1500 * i / 44100);
  }
  var f = A.detectFormants(buf, 44100);
  assert(f.f1 > 0, 'detects at least one formant');
  assert(typeof f.f2 === 'number', 'f2 is a number');
  assert(f.spectrum.length === 512, 'returns spectrum array');

  var silence = new Float32Array(2048);
  f = A.detectFormants(silence, 44100);
  assert(f.f1 === 0, 'silence returns no formants');
})();

console.log('\n=== computeHarmonics ===');
(function() {
  var freqData = new Float32Array(1024);
  freqData.fill(-100);
  var binHz = 44100 / 2048;
  for (var h = 1; h <= 5; h++) {
    var bin = Math.round(h * 200 / binHz);
    if (bin < freqData.length) freqData[bin] = -20 + h * -5;
  }
  var harmonics = A.computeHarmonics(freqData, 200, 44100, 2048);
  assert(harmonics.length >= 5, 'finds at least 5 harmonics');
  assert(harmonics[0].harmonic === 1, 'first is fundamental');
  approx(harmonics[0].hz, 200, 1, 'fundamental at 200 Hz');

  harmonics = A.computeHarmonics(freqData, 0, 44100, 2048);
  assert(harmonics.length === 0, 'no harmonics when pitch is 0');
})();

console.log('\n=== computeRMS / computeRMSdB ===');
(function() {
  var buf = new Float32Array(1024);
  for (var i = 0; i < buf.length; i++) buf[i] = 0.5;
  approx(A.computeRMS(buf), 0.5, 0.001, 'RMS of constant 0.5');

  var sine = generateSine(440, 44100, 0.05);
  var rms = A.computeRMS(sine);
  approx(rms, 1 / Math.sqrt(2), 0.02, 'RMS of unit sine ~ 0.707');

  var db = A.computeRMSdB(sine);
  approx(db, -3.01, 0.5, 'dB of unit sine ~ -3 dB');

  var silence = new Float32Array(1024);
  db = A.computeRMSdB(silence);
  assert(db === -Infinity, 'silence returns -Infinity dB');
})();

console.log('\n=== VoiceStats ===');
(function() {
  var stats = new A.VoiceStats();
  stats.update(200, 0.1, 100);
  stats.update(205, 0.12, 200);
  stats.update(195, 0.08, 300);
  stats.update(200, 0.15, 400);
  stats.update(210, 0.09, 500);
  var s = stats.getStats(1500);
  assert(s.jitter > 0, 'jitter is positive with varying pitch');
  assert(s.shimmer > 0, 'shimmer is positive with varying amplitude');
  assert(typeof s.range === 'number', 'range is a number');

  stats.reset();
  s = stats.getStats(2000);
  assert(s.jitter === 0, 'jitter is 0 after reset');
  assert(s.rate === 0, 'rate is 0 after reset');
})();

console.log('\n=== FFT ===');
(function() {
  var n = 8;
  var re = new Float32Array([1, 0, 0, 0, 0, 0, 0, 0]);
  var im = new Float32Array(n);
  E.realFFT(re, im, false);
  for (var i = 0; i < n; i++) {
    approx(re[i], 1, 0.001, 'impulse FFT re[' + i + '] = 1');
    approx(im[i], 0, 0.001, 'impulse FFT im[' + i + '] = 0');
  }

  var re2 = new Float32Array([1, 1, 1, 1, 0, 0, 0, 0]);
  var im2 = new Float32Array(n);
  E.realFFT(re2, im2, false);
  E.realFFT(re2, im2, true);
  approx(re2[0], 1, 0.001, 'FFT round-trip re[0]');
  approx(re2[4], 0, 0.001, 'FFT round-trip re[4]');
})();

console.log('\n=== hann ===');
(function() {
  approx(E.hann(0, 8), 0, 0.001, 'hann(0, 8) = 0');
  approx(E.hann(4, 8), 1, 0.001, 'hann(4, 8) = 1');
  assert(E.hann(2, 8) > 0 && E.hann(2, 8) < 1, 'hann mid-value between 0 and 1');
})();

console.log('\n=== pitchShift ===');
(function() {
  var sine = generateSine(440, 44100, 0.2);
  var shifted = E.pitchShift(sine, 12, 44100);
  assert(shifted.length === sine.length, 'output same length as input');

  var rmsOut = 0;
  for (var j = 0; j < shifted.length; j++) rmsOut += shifted[j] * shifted[j];
  rmsOut = Math.sqrt(rmsOut / shifted.length);
  assert(rmsOut > 0.001, 'pitch-shifted signal has energy');

  var identity = E.pitchShift(sine, 0, 44100);
  assert(identity.length === sine.length, 'identity shift preserves length');
})();

console.log('\n=== formantShift ===');
(function() {
  var sine = generateSine(440, 44100, 0.2);
  var shifted = E.formantShift(sine, 5, 44100);
  assert(shifted.length === sine.length, 'formant-shifted output same length');

  var rmsOut = 0;
  for (var i = 0; i < shifted.length; i++) rmsOut += shifted[i] * shifted[i];
  rmsOut = Math.sqrt(rmsOut / shifted.length);
  assert(rmsOut > 0, 'formant-shifted signal has energy');
})();

console.log('\n=== harmonize ===');
(function() {
  var sine = generateSine(440, 44100, 0.1);
  var harm = E.harmonize(sine, 3, 0.5, 44100);
  assert(harm.length === sine.length, 'harmonized output same length');

  var maxAmp = 0;
  for (var i = 0; i < harm.length; i++) if (Math.abs(harm[i]) > maxAmp) maxAmp = Math.abs(harm[i]);
  assert(maxAmp > 0, 'harmonized signal has content');
})();

console.log('\n=== generateIR ===');
(function() {
  var ir = E.generateIR('room', 44100);
  assert(ir.length > 0, 'room IR has length');
  assert(ir.length < 44100 * 1, 'room IR is shorter than 1s');

  var irCath = E.generateIR('cathedral', 44100);
  assert(irCath.length > ir.length, 'cathedral IR longer than room');

  var irCave = E.generateIR('cave', 44100);
  assert(irCave.length > irCath.length, 'cave IR longer than cathedral');
})();

console.log('\n=== applyReverb ===');
(function() {
  var sine = generateSine(440, 44100, 0.05);
  var ir = E.generateIR('room', 44100);
  var wet = E.applyReverb(sine, ir, 0.5);
  assert(wet.length === sine.length, 'reverb output same length');

  var dry = E.applyReverb(sine, ir, 0.0);
  var diff = 0;
  for (var i = 0; i < dry.length; i++) diff += Math.abs(dry[i] - sine[i]);
  approx(diff / dry.length, 0, 0.001, 'mix=0 returns dry signal');
})();

console.log('\n=== robotize ===');
(function() {
  var sine = generateSine(200, 44100, 0.05);
  var robot = E.robotize(sine, 150, 44100);
  assert(robot.length === sine.length, 'robot output same length');

  var maxAmp = 0;
  for (var i = 0; i < robot.length; i++) if (Math.abs(robot[i]) > maxAmp) maxAmp = Math.abs(robot[i]);
  assert(maxAmp > 0 && maxAmp <= 1, 'robot signal bounded');
})();

console.log('\n=== whisperize ===');
(function() {
  var sine = generateSine(440, 44100, 0.2);
  var whispered = E.whisperize(sine, 1.0, 44100);
  assert(whispered.length === sine.length, 'whisper output same length');

  var rms = 0;
  for (var i = 0; i < whispered.length; i++) rms += whispered[i] * whispered[i];
  rms = Math.sqrt(rms / whispered.length);
  assert(rms > 0, 'whispered signal has energy');

  var identity = E.whisperize(sine, 0, 44100);
  var identityRms = 0;
  for (var j = 0; j < identity.length; j++) identityRms += identity[j] * identity[j];
  identityRms = Math.sqrt(identityRms / identity.length);
  assert(identityRms > 0.3, 'amount=0 preserves most energy');
})();

console.log('\n=== PhaseVocoder ===');
(function() {
  var pv = new E.PhaseVocoder(2048, 512);
  assert(pv.fftSize === 2048, 'PV fftSize set');
  assert(pv.hop === 512, 'PV hop set');

  var sine = generateSine(440, 44100, 0.3);
  var out = pv.process(sine, 1.0);
  assert(out.length > 0, 'PV produces output');

  pv.reset();
  assert(pv.lastPhase[0] === 0, 'PV reset clears state');
})();

console.log('\n========================================');
console.log('Total: ' + (passed + failed) + '  Passed: ' + passed + '  Failed: ' + failed);
if (failed > 0) process.exit(1);
