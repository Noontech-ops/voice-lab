(function(exports) {
  'use strict';

  var FFT_SIZE = 2048;
  var HOP = FFT_SIZE / 4;

  function hann(n, N) {
    return 0.5 * (1 - Math.cos(2 * Math.PI * n / N));
  }

  function realFFT(re, im, inverse) {
    var n = re.length;
    var bits = Math.round(Math.log2(n));

    for (var i = 0; i < n; i++) {
      var j = 0;
      for (var b = 0; b < bits; b++) j = (j << 1) | ((i >> b) & 1);
      if (j > i) {
        var tmp = re[i]; re[i] = re[j]; re[j] = tmp;
        tmp = im[i]; im[i] = im[j]; im[j] = tmp;
      }
    }

    for (var size = 2; size <= n; size *= 2) {
      var half = size / 2;
      var angle = (inverse ? 1 : -1) * 2 * Math.PI / size;
      var wRe = Math.cos(angle), wIm = Math.sin(angle);
      for (var k = 0; k < n; k += size) {
        var curRe = 1, curIm = 0;
        for (var m = 0; m < half; m++) {
          var tRe = curRe * re[k + m + half] - curIm * im[k + m + half];
          var tIm = curRe * im[k + m + half] + curIm * re[k + m + half];
          re[k + m + half] = re[k + m] - tRe;
          im[k + m + half] = im[k + m] - tIm;
          re[k + m] += tRe;
          im[k + m] += tIm;
          var nextRe = curRe * wRe - curIm * wIm;
          curIm = curRe * wIm + curIm * wRe;
          curRe = nextRe;
        }
      }
    }

    if (inverse) {
      for (var i2 = 0; i2 < n; i2++) { re[i2] /= n; im[i2] /= n; }
    }
  }

  function PhaseVocoder(fftSize, hopSize) {
    this.fftSize = fftSize;
    this.hop = hopSize;
    this.lastPhase = new Float32Array(fftSize);
    this.sumPhase = new Float32Array(fftSize);
    this.outAccum = new Float32Array(fftSize * 2);
    this.window = new Float32Array(fftSize);
    for (var i = 0; i < fftSize; i++) this.window[i] = hann(i, fftSize);
    this.expectedPhase = 2 * Math.PI * this.hop / this.fftSize;
  }

  PhaseVocoder.prototype.process = function(input, pitchRatio) {
    var N = this.fftSize;
    var hop = this.hop;
    var outputHop = Math.round(hop / pitchRatio);
    var outLen = Math.round(input.length * pitchRatio);
    var output = new Float32Array(outLen);

    var re = new Float32Array(N);
    var im = new Float32Array(N);
    var mag = new Float32Array(N);
    var freq = new Float32Array(N);

    for (var pos = 0; pos + N < input.length; pos += hop) {
      for (var i = 0; i < N; i++) {
        re[i] = input[pos + i] * this.window[i];
        im[i] = 0;
      }

      realFFT(re, im, false);

      for (var k = 0; k < N; k++) {
        mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
        var phase = Math.atan2(im[k], re[k]);
        var delta = phase - this.lastPhase[k];
        this.lastPhase[k] = phase;

        delta -= k * this.expectedPhase;
        delta = delta - Math.round(delta / (2 * Math.PI)) * 2 * Math.PI;

        freq[k] = k * this.expectedPhase + delta;
        this.sumPhase[k] += freq[k] * pitchRatio;
      }

      for (var k2 = 0; k2 < N; k2++) {
        re[k2] = mag[k2] * Math.cos(this.sumPhase[k2]);
        im[k2] = mag[k2] * Math.sin(this.sumPhase[k2]);
      }

      realFFT(re, im, true);

      var outPos = Math.round(pos * pitchRatio);
      for (var j = 0; j < N; j++) {
        if (outPos + j < output.length) {
          output[outPos + j] += re[j] * this.window[j];
        }
      }
    }

    var normFactor = N / (2 * hop);
    for (var n = 0; n < output.length; n++) output[n] /= normFactor;

    return output;
  };

  PhaseVocoder.prototype.reset = function() {
    this.lastPhase.fill(0);
    this.sumPhase.fill(0);
    this.outAccum.fill(0);
  };

  function pitchShift(input, semitones, sampleRate) {
    var ratio = Math.pow(2, semitones / 12);
    var pv = new PhaseVocoder(FFT_SIZE, HOP);
    var stretched = pv.process(input, ratio);
    var outLen = input.length;
    var output = new Float32Array(outLen);
    for (var i = 0; i < outLen; i++) {
      var srcIdx = i * ratio;
      var lo = Math.floor(srcIdx);
      var frac = srcIdx - lo;
      if (lo + 1 < stretched.length) {
        output[i] = stretched[lo] * (1 - frac) + stretched[lo + 1] * frac;
      }
    }
    return output;
  }

  function formantShift(input, semitones, sampleRate) {
    var ratio = Math.pow(2, semitones / 12);
    var N = FFT_SIZE;
    var hop = HOP;
    var output = new Float32Array(input.length);
    var win = new Float32Array(N);
    for (var i = 0; i < N; i++) win[i] = hann(i, N);

    var re = new Float32Array(N);
    var im = new Float32Array(N);

    for (var pos = 0; pos + N < input.length; pos += hop) {
      for (var i2 = 0; i2 < N; i2++) { re[i2] = input[pos + i2] * win[i2]; im[i2] = 0; }
      realFFT(re, im, false);

      var mag = new Float32Array(N / 2);
      var phase = new Float32Array(N / 2);
      for (var k = 0; k < N / 2; k++) {
        mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
        phase[k] = Math.atan2(im[k], re[k]);
      }

      var envelope = new Float32Array(N / 2);
      var cepRe = new Float32Array(N);
      var cepIm = new Float32Array(N);
      for (var k2 = 0; k2 < N; k2++) {
        cepRe[k2] = mag[k2 < N / 2 ? k2 : N - k2] > 0 ? Math.log(mag[k2 < N / 2 ? k2 : N - k2]) : -20;
        cepIm[k2] = 0;
      }
      realFFT(cepRe, cepIm, true);

      var lifter = 30;
      for (var q = lifter; q < N - lifter; q++) { cepRe[q] = 0; cepIm[q] = 0; }
      realFFT(cepRe, cepIm, false);
      for (var k3 = 0; k3 < N / 2; k3++) envelope[k3] = Math.exp(cepRe[k3]);

      var newMag = new Float32Array(N / 2);
      for (var k4 = 0; k4 < N / 2; k4++) {
        var srcBin = Math.round(k4 / ratio);
        var envOld = (srcBin < N / 2) ? envelope[srcBin] : envelope[N / 2 - 1];
        var envNew = envelope[k4];
        var fine = (envOld > 1e-10) ? mag[k4] / envOld : 0;
        newMag[k4] = fine * envNew;
      }

      for (var k5 = 0; k5 < N / 2; k5++) {
        re[k5] = newMag[k5] * Math.cos(phase[k5]);
        im[k5] = newMag[k5] * Math.sin(phase[k5]);
      }
      for (var k6 = N / 2; k6 < N; k6++) {
        re[k6] = re[N - k6];
        im[k6] = -im[N - k6];
      }
      realFFT(re, im, true);

      for (var j = 0; j < N; j++) {
        if (pos + j < output.length) output[pos + j] += re[j] * win[j];
      }
    }

    var norm = N / (2 * hop);
    for (var n = 0; n < output.length; n++) output[n] /= norm;
    return output;
  }

  function harmonize(input, interval, mix, sampleRate) {
    var semitones = [0, 3, 4, 5, 7, 12][interval] || interval;
    var harmony = pitchShift(input, semitones, sampleRate);
    var output = new Float32Array(input.length);
    var wet = mix;
    var dry = 1 - mix * 0.5;
    for (var i = 0; i < input.length; i++) {
      output[i] = input[i] * dry + (i < harmony.length ? harmony[i] : 0) * wet;
    }
    return output;
  }

  function generateIR(type, sampleRate) {
    var params = {
      room: { decay: 0.3, size: 0.02, density: 8, preDelay: 0.005 },
      cathedral: { decay: 2.5, size: 0.08, density: 20, preDelay: 0.03 },
      cave: { decay: 4.0, size: 0.15, density: 30, preDelay: 0.06 }
    }[type] || { decay: 1.0, size: 0.05, density: 15, preDelay: 0.02 };

    var len = Math.floor(sampleRate * (params.decay + 0.1));
    var ir = new Float32Array(len);

    var preDelaySamples = Math.floor(params.preDelay * sampleRate);
    for (var e = 0; e < params.density; e++) {
      var delay = preDelaySamples + Math.floor(Math.random() * params.size * sampleRate);
      if (delay < len) {
        var amp = 0.5 + Math.random() * 0.5;
        ir[delay] += amp * (Math.random() > 0.5 ? 1 : -1);
      }
    }

    var decayRate = -6.908 / (params.decay * sampleRate);
    for (var i = 0; i < len; i++) {
      var noise = (Math.random() * 2 - 1) * Math.exp(decayRate * i);
      ir[i] += noise * 0.1;
    }

    return ir;
  }

  function applyReverb(input, irData, mix) {
    var output = new Float32Array(input.length);
    var convLen = Math.min(irData.length, input.length);
    var wet = new Float32Array(input.length);

    for (var i = 0; i < input.length; i++) {
      var sum = 0;
      var jMax = Math.min(i + 1, convLen);
      for (var j = 0; j < jMax; j++) {
        sum += input[i - j] * irData[j];
      }
      wet[i] = sum;
    }

    for (var k = 0; k < input.length; k++) {
      output[k] = input[k] * (1 - mix) + wet[k] * mix;
    }
    return output;
  }

  function robotize(input, carrierFreq, sampleRate) {
    var output = new Float32Array(input.length);
    for (var i = 0; i < input.length; i++) {
      var carrier = Math.cos(2 * Math.PI * carrierFreq * i / sampleRate);
      output[i] = input[i] * carrier;
    }
    return output;
  }

  function whisperize(input, amount, sampleRate) {
    var N = FFT_SIZE;
    var hop = HOP;
    var output = new Float32Array(input.length);
    var win = new Float32Array(N);
    for (var i = 0; i < N; i++) win[i] = hann(i, N);

    var re = new Float32Array(N);
    var im = new Float32Array(N);

    for (var pos = 0; pos + N < input.length; pos += hop) {
      for (var i2 = 0; i2 < N; i2++) { re[i2] = input[pos + i2] * win[i2]; im[i2] = 0; }
      realFFT(re, im, false);

      for (var k = 0; k < N; k++) {
        var mag = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
        var noisePhase = Math.random() * 2 * Math.PI;
        var origPhase = Math.atan2(im[k], re[k]);
        var phase = origPhase * (1 - amount) + noisePhase * amount;
        re[k] = mag * Math.cos(phase);
        im[k] = mag * Math.sin(phase);
      }

      realFFT(re, im, true);

      for (var j = 0; j < N; j++) {
        if (pos + j < output.length) output[pos + j] += re[j] * win[j];
      }
    }

    var norm = N / (2 * hop);
    for (var n = 0; n < output.length; n++) output[n] /= norm;
    return output;
  }

  exports.VoiceEffects = {
    PhaseVocoder: PhaseVocoder,
    realFFT: realFFT,
    hann: hann,
    pitchShift: pitchShift,
    formantShift: formantShift,
    harmonize: harmonize,
    generateIR: generateIR,
    applyReverb: applyReverb,
    robotize: robotize,
    whisperize: whisperize
  };

})(typeof window !== 'undefined' ? window : module.exports);
