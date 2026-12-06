(function(exports) {
  'use strict';

  var FFT_SIZE = 2048;
  var SAMPLE_RATE = 44100;
  var NOTE_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];

  function hzToNote(hz) {
    if (hz <= 0) return { name: '—', octave: 0, cents: 0 };
    var midi = 12 * Math.log2(hz / 440) + 69;
    var rounded = Math.round(midi);
    var cents = Math.round((midi - rounded) * 100);
    return {
      name: NOTE_NAMES[((rounded % 12) + 12) % 12],
      octave: Math.floor(rounded / 12) - 1,
      cents: cents
    };
  }

  function hzToMel(hz) {
    return 2595 * Math.log10(1 + hz / 700);
  }

  function detectPitch(buf, sampleRate) {
    var n = buf.length;
    var rms = 0;
    for (var i = 0; i < n; i++) rms += buf[i] * buf[i];
    rms = Math.sqrt(rms / n);
    if (rms < 0.01) return 0;

    var r = new Float32Array(n);
    for (var lag = 0; lag < n; lag++) {
      var sum = 0;
      for (var j = 0; j < n - lag; j++) sum += buf[j] * buf[j + lag];
      r[lag] = sum;
    }

    var minLag = Math.floor(sampleRate / 600);
    var maxLag = Math.floor(sampleRate / 60);
    if (maxLag >= n) maxLag = n - 1;

    var d = new Float32Array(n);
    d[0] = 1;
    var cumSum = 0;
    for (var tau = 1; tau < n; tau++) {
      d[tau] = r[0] + (r[0] - 2 * r[tau]);
      cumSum += d[tau];
      d[tau] = d[tau] * tau / (cumSum || 1);
    }

    var bestTau = -1;
    var threshold = 0.1;
    for (var t = minLag; t < maxLag; t++) {
      if (d[t] < threshold) {
        while (t + 1 < maxLag && d[t + 1] < d[t]) t++;
        bestTau = t;
        break;
      }
    }

    if (bestTau < 0) {
      var minVal = Infinity;
      for (var t2 = minLag; t2 < maxLag; t2++) {
        if (d[t2] < minVal) { minVal = d[t2]; bestTau = t2; }
      }
      if (minVal > 0.4) return 0;
    }

    if (bestTau > 0 && bestTau < n - 1) {
      var a = d[bestTau - 1];
      var b = d[bestTau];
      var c = d[bestTau + 1];
      var shift = (a - c) / (2 * (a - 2 * b + c));
      if (Math.abs(shift) < 1) bestTau += shift;
    }

    return sampleRate / bestTau;
  }

  function computeLPC(frame, order) {
    var n = frame.length;
    var r = new Float64Array(order + 1);
    for (var i = 0; i <= order; i++) {
      var s = 0;
      for (var j = 0; j < n - i; j++) s += frame[j] * frame[j + i];
      r[i] = s;
    }
    if (r[0] === 0) return new Float64Array(order);

    var a = new Float64Array(order);
    var aTemp = new Float64Array(order);
    var e = r[0];

    for (var m = 0; m < order; m++) {
      var lambda = 0;
      for (var j2 = 0; j2 < m; j2++) lambda += a[j2] * r[m - j2];
      lambda = (r[m + 1] - lambda) / e;

      for (var j3 = 0; j3 < m; j3++) aTemp[j3] = a[j3] - lambda * a[m - 1 - j3];
      aTemp[m] = lambda;
      for (var j4 = 0; j4 <= m; j4++) a[j4] = aTemp[j4];

      e *= (1 - lambda * lambda);
      if (e <= 0) break;
    }
    return a;
  }

  function lpcToSpectrum(a, nPoints) {
    var spectrum = new Float32Array(nPoints);
    for (var i = 0; i < nPoints; i++) {
      var freq = i / nPoints * Math.PI;
      var re = 1, im = 0;
      for (var k = 0; k < a.length; k++) {
        re -= a[k] * Math.cos((k + 1) * freq);
        im += a[k] * Math.sin((k + 1) * freq);
      }
      var mag = re * re + im * im;
      spectrum[i] = mag > 1e-10 ? 1 / mag : 0;
    }
    return spectrum;
  }

  function detectFormants(buf, sampleRate) {
    var order = Math.floor(sampleRate / 1000) + 2;
    if (order > 20) order = 20;

    var windowed = new Float32Array(buf.length);
    for (var i = 0; i < buf.length; i++) {
      windowed[i] = buf[i] * (0.54 - 0.46 * Math.cos(2 * Math.PI * i / (buf.length - 1)));
    }

    var a = computeLPC(windowed, order);
    var spec = lpcToSpectrum(a, 512);

    var formants = [];
    for (var j = 2; j < spec.length - 1; j++) {
      if (spec[j] > spec[j - 1] && spec[j] > spec[j + 1]) {
        var hz = j / 512 * sampleRate / 2;
        if (hz > 90 && hz < 5000) formants.push(hz);
      }
    }
    formants.sort(function(x, y) { return x - y; });
    return { f1: formants[0] || 0, f2: formants[1] || 0, f3: formants[2] || 0, spectrum: spec };
  }

  function computeHarmonics(freqData, fundamentalHz, sampleRate, fftSize) {
    if (fundamentalHz <= 0) return [];
    var binHz = sampleRate / fftSize;
    var harmonics = [];
    for (var h = 1; h <= 16; h++) {
      var targetBin = Math.round(h * fundamentalHz / binHz);
      if (targetBin >= freqData.length) break;
      var lo = Math.max(0, targetBin - 2);
      var hi = Math.min(freqData.length - 1, targetBin + 2);
      var peak = -Infinity;
      for (var b = lo; b <= hi; b++) {
        if (freqData[b] > peak) peak = freqData[b];
      }
      harmonics.push({ harmonic: h, db: peak, hz: h * fundamentalHz });
    }
    return harmonics;
  }

  function computeRMS(buf) {
    var sum = 0;
    for (var i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    return Math.sqrt(sum / buf.length);
  }

  function computeRMSdB(buf) {
    var rms = computeRMS(buf);
    return rms > 0 ? 20 * Math.log10(rms) : -Infinity;
  }

  function VoiceStats() {
    this.pitchHistory = [];
    this.ampHistory = [];
    this.ampPeakTimes = [];
    this.startTime = 0;
  }

  VoiceStats.prototype.update = function(pitch, rms, now) {
    if (this.startTime === 0) this.startTime = now;

    if (pitch > 0) this.pitchHistory.push(pitch);
    this.ampHistory.push(rms);

    if (this.ampHistory.length > 3) {
      var n = this.ampHistory.length;
      var prev = this.ampHistory[n - 2];
      var curr = this.ampHistory[n - 1];
      var pprev = this.ampHistory[n - 3];
      if (prev > pprev && prev > curr && prev > 0.05) {
        this.ampPeakTimes.push(now);
      }
    }
  };

  VoiceStats.prototype.getStats = function(now) {
    var elapsed = (now - this.startTime) / 1000;
    var rate = elapsed > 1 ? this.ampPeakTimes.length / elapsed : 0;

    var range = 0;
    if (this.pitchHistory.length > 2) {
      var sorted = this.pitchHistory.slice().sort(function(a, b) { return a - b; });
      var lo = sorted[Math.floor(sorted.length * 0.05)];
      var hi = sorted[Math.floor(sorted.length * 0.95)];
      if (lo > 0 && hi > 0) range = 12 * Math.log2(hi / lo);
    }

    var jitter = 0;
    if (this.pitchHistory.length > 2) {
      var diffs = 0;
      for (var i = 1; i < this.pitchHistory.length; i++) {
        diffs += Math.abs(this.pitchHistory[i] - this.pitchHistory[i - 1]);
      }
      var mean = 0;
      for (var j = 0; j < this.pitchHistory.length; j++) mean += this.pitchHistory[j];
      mean /= this.pitchHistory.length;
      jitter = (diffs / (this.pitchHistory.length - 1)) / (mean || 1) * 100;
    }

    var shimmer = 0;
    if (this.ampHistory.length > 2) {
      var diffs2 = 0;
      for (var k = 1; k < this.ampHistory.length; k++) {
        diffs2 += Math.abs(this.ampHistory[k] - this.ampHistory[k - 1]);
      }
      var mean2 = 0;
      for (var m = 0; m < this.ampHistory.length; m++) mean2 += this.ampHistory[m];
      mean2 /= this.ampHistory.length;
      shimmer = (diffs2 / (this.ampHistory.length - 1)) / (mean2 || 1) * 100;
    }

    return { rate: rate, range: range, jitter: jitter, shimmer: shimmer };
  };

  VoiceStats.prototype.reset = function() {
    this.pitchHistory = [];
    this.ampHistory = [];
    this.ampPeakTimes = [];
    this.startTime = 0;
  };

  function PitchContourRenderer(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.history = [];
    this.maxPoints = 200;
  }

  PitchContourRenderer.prototype.push = function(hz) {
    this.history.push(hz);
    if (this.history.length > this.maxPoints) this.history.shift();
  };

  PitchContourRenderer.prototype.draw = function() {
    var c = this.canvas, ctx = this.ctx;
    c.width = c.clientWidth * (window.devicePixelRatio || 1);
    c.height = c.clientHeight * (window.devicePixelRatio || 1);
    ctx.scale(window.devicePixelRatio || 1, window.devicePixelRatio || 1);
    var w = c.clientWidth, h = c.clientHeight;

    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--surface-2').trim();
    ctx.fillRect(0, 0, w, h);

    if (this.history.length < 2) return;

    var minHz = 60, maxHz = 500;
    var voiced = this.history.filter(function(v) { return v > 0; });
    if (voiced.length > 0) {
      var lo = Math.min.apply(null, voiced);
      var hi = Math.max.apply(null, voiced);
      minHz = Math.max(50, lo - 20);
      maxHz = Math.min(800, hi + 50);
    }

    ctx.strokeStyle = 'rgba(107,114,128,0.3)';
    ctx.lineWidth = 0.5;
    for (var g = minHz; g <= maxHz; g += 50) {
      var gy = h - (g - minHz) / (maxHz - minHz) * h;
      ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke();
    }

    var accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    var started = false;
    for (var i = 0; i < this.history.length; i++) {
      if (this.history[i] <= 0) { started = false; continue; }
      var x = (i / this.maxPoints) * w;
      var y = h - ((this.history[i] - minHz) / (maxHz - minHz)) * h;
      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  };

  function SpectrogramRenderer(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.imageData = null;
    this.column = 0;
  }

  SpectrogramRenderer.prototype.push = function(freqData) {
    var c = this.canvas;
    var w = Math.floor(c.clientWidth);
    var h = Math.floor(c.clientHeight);
    if (c.width !== w || c.height !== h) {
      c.width = w; c.height = h;
      this.imageData = this.ctx.createImageData(w, h);
      this.column = 0;
    }
    if (!this.imageData) return;

    var maxMel = hzToMel(SAMPLE_RATE / 2);
    var data = this.imageData.data;

    for (var row = 0; row < h; row++) {
      var mel = (1 - row / h) * maxMel;
      var hz = 700 * (Math.pow(10, mel / 2595) - 1);
      var bin = Math.round(hz / (SAMPLE_RATE / FFT_SIZE));
      if (bin >= freqData.length) bin = freqData.length - 1;
      var val = (freqData[bin] + 100) / 100;
      if (val < 0) val = 0;
      if (val > 1) val = 1;

      var idx = (row * w + this.column) * 4;
      var r = Math.floor(val * val * 220);
      var g = Math.floor(val * 180 + (val > 0.6 ? (val - 0.6) * 300 : 0));
      var b = Math.floor(val * 80);
      data[idx] = r; data[idx + 1] = g; data[idx + 2] = b; data[idx + 3] = 255;
    }

    this.ctx.putImageData(this.imageData, 0, 0);
    this.column = (this.column + 1) % w;

    this.ctx.fillStyle = 'rgba(255,255,255,0.8)';
    this.ctx.fillRect(this.column, 0, 2, h);
  };

  var VOWEL_TARGETS = [
    { label: 'i', f1: 270, f2: 2290 },
    { label: 'e', f1: 390, f2: 2050 },
    { label: 'a', f1: 730, f2: 1090 },
    { label: 'o', f1: 570, f2: 840 },
    { label: 'u', f1: 300, f2: 870 },
    { label: 'ɛ', f1: 530, f2: 1840 },
    { label: 'ɔ', f1: 590, f2: 880 },
    { label: 'ɪ', f1: 390, f2: 1990 },
    { label: 'ʊ', f1: 440, f2: 1020 },
    { label: 'ə', f1: 500, f2: 1500 }
  ];

  function FormantRenderer(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dots = [];
    this.maxDots = 150;
  }

  FormantRenderer.prototype.push = function(f1, f2) {
    if (f1 > 0 && f2 > 0) {
      this.dots.push({ f1: f1, f2: f2, age: 1 });
      if (this.dots.length > this.maxDots) this.dots.shift();
    }
  };

  FormantRenderer.prototype.draw = function() {
    var c = this.canvas, ctx = this.ctx;
    c.width = c.clientWidth * (window.devicePixelRatio || 1);
    c.height = c.clientHeight * (window.devicePixelRatio || 1);
    ctx.scale(window.devicePixelRatio || 1, window.devicePixelRatio || 1);
    var w = c.clientWidth, h = c.clientHeight;

    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--surface-2').trim();
    ctx.fillRect(0, 0, w, h);

    var f1Min = 200, f1Max = 900, f2Min = 600, f2Max = 2600;

    ctx.font = '10px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(107,114,128,0.5)';
    for (var v = 0; v < VOWEL_TARGETS.length; v++) {
      var vt = VOWEL_TARGETS[v];
      var vx = w - (vt.f2 - f2Min) / (f2Max - f2Min) * w;
      var vy = h - (vt.f1 - f1Min) / (f1Max - f1Min) * h;
      ctx.fillText(vt.label, vx, vy + 4);
    }

    var accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    for (var i = 0; i < this.dots.length; i++) {
      var d = this.dots[i];
      var alpha = (i / this.dots.length) * 0.8 + 0.2;
      var x = w - (d.f2 - f2Min) / (f2Max - f2Min) * w;
      var y = h - (d.f1 - f1Min) / (f1Max - f1Min) * h;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  };

  function HarmonicsRenderer(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.data = [];
  }

  HarmonicsRenderer.prototype.update = function(harmonics) {
    this.data = harmonics;
  };

  HarmonicsRenderer.prototype.draw = function() {
    var c = this.canvas, ctx = this.ctx;
    c.width = c.clientWidth * (window.devicePixelRatio || 1);
    c.height = c.clientHeight * (window.devicePixelRatio || 1);
    ctx.scale(window.devicePixelRatio || 1, window.devicePixelRatio || 1);
    var w = c.clientWidth, h = c.clientHeight;

    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--surface-2').trim();
    ctx.fillRect(0, 0, w, h);

    if (this.data.length === 0) return;

    var maxDb = -20, minDb = -100;
    var barW = w / this.data.length;
    var accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();

    for (var i = 0; i < this.data.length; i++) {
      var norm = (this.data[i].db - minDb) / (maxDb - minDb);
      if (norm < 0) norm = 0;
      if (norm > 1) norm = 1;
      var barH = norm * h * 0.9;
      var x = i * barW + 2;

      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.3 + norm * 0.7;
      ctx.fillRect(x, h - barH, barW - 4, barH);

      ctx.globalAlpha = 0.5;
      ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--muted').trim();
      ctx.font = '9px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('H' + this.data[i].harmonic, x + (barW - 4) / 2, h - 4);
    }
    ctx.globalAlpha = 1;
  };

  function EnvelopeRenderer(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.history = [];
    this.maxPoints = 200;
  }

  EnvelopeRenderer.prototype.push = function(db) {
    this.history.push(db);
    if (this.history.length > this.maxPoints) this.history.shift();
  };

  EnvelopeRenderer.prototype.draw = function() {
    var c = this.canvas, ctx = this.ctx;
    c.width = c.clientWidth * (window.devicePixelRatio || 1);
    c.height = c.clientHeight * (window.devicePixelRatio || 1);
    ctx.scale(window.devicePixelRatio || 1, window.devicePixelRatio || 1);
    var w = c.clientWidth, h = c.clientHeight;

    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--surface-2').trim();
    ctx.fillRect(0, 0, w, h);

    if (this.history.length < 2) return;

    var minDb = -60, maxDb = 0;

    ctx.strokeStyle = 'rgba(107,114,128,0.3)';
    ctx.lineWidth = 0.5;
    for (var g = minDb; g <= maxDb; g += 10) {
      var gy = h - (g - minDb) / (maxDb - minDb) * h;
      ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke();
    }

    var accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.15;
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (var i = 0; i < this.history.length; i++) {
      var x = (i / this.maxPoints) * w;
      var db = Math.max(minDb, Math.min(maxDb, this.history[i]));
      var y = h - (db - minDb) / (maxDb - minDb) * h;
      ctx.lineTo(x, y);
    }
    ctx.lineTo((this.history.length - 1) / this.maxPoints * w, h);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (var j = 0; j < this.history.length; j++) {
      var x2 = (j / this.maxPoints) * w;
      var db2 = Math.max(minDb, Math.min(maxDb, this.history[j]));
      var y2 = h - (db2 - minDb) / (maxDb - minDb) * h;
      if (j === 0) ctx.moveTo(x2, y2);
      else ctx.lineTo(x2, y2);
    }
    ctx.stroke();
  };

  exports.VoiceAnalysis = {
    FFT_SIZE: FFT_SIZE,
    SAMPLE_RATE: SAMPLE_RATE,
    hzToNote: hzToNote,
    hzToMel: hzToMel,
    detectPitch: detectPitch,
    computeLPC: computeLPC,
    lpcToSpectrum: lpcToSpectrum,
    detectFormants: detectFormants,
    computeHarmonics: computeHarmonics,
    computeRMS: computeRMS,
    computeRMSdB: computeRMSdB,
    VoiceStats: VoiceStats,
    PitchContourRenderer: PitchContourRenderer,
    SpectrogramRenderer: SpectrogramRenderer,
    FormantRenderer: FormantRenderer,
    HarmonicsRenderer: HarmonicsRenderer,
    EnvelopeRenderer: EnvelopeRenderer
  };

})(typeof window !== 'undefined' ? window : module.exports);
