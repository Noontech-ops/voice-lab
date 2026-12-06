(function() {
  'use strict';

  var A = window.VoiceAnalysis;
  var E = window.VoiceEffects;

  var audioCtx = null;
  var analyserNode = null;
  var sourceNode = null;
  var stream = null;
  var running = false;
  var monitorNode = null;

  var pitchRenderer, spectrogramRenderer, formantRenderer, harmonicsRenderer, envelopeRenderer;
  var voiceStats;

  var effectState = {
    pitch: { on: false, semitones: 0 },
    formant: { on: false, semitones: 0 },
    harmonizer: { on: false, interval: 3, mix: 0.5 },
    reverb: { on: false, type: 'room', mix: 0.3, ir: null },
    robot: { on: false, freq: 150 },
    whisper: { on: false, amount: 0.8 }
  };

  function init() {
    pitchRenderer = new A.PitchContourRenderer(document.getElementById('cv-pitch'));
    spectrogramRenderer = new A.SpectrogramRenderer(document.getElementById('cv-spectrogram'));
    formantRenderer = new A.FormantRenderer(document.getElementById('cv-formant'));
    harmonicsRenderer = new A.HarmonicsRenderer(document.getElementById('cv-harmonics'));
    envelopeRenderer = new A.EnvelopeRenderer(document.getElementById('cv-envelope'));
    voiceStats = new A.VoiceStats();

    document.getElementById('mic-btn').addEventListener('click', toggleMic);
    document.getElementById('monitor-cb').addEventListener('change', toggleMonitor);
    setupEffectsUI();
  }

  function setupEffectsUI() {
    var checkboxes = document.querySelectorAll('[data-fx]');
    for (var i = 0; i < checkboxes.length; i++) {
      checkboxes[i].addEventListener('change', function() {
        var fx = this.getAttribute('data-fx');
        effectState[fx].on = this.checked;
      });
    }

    var ranges = document.querySelectorAll('[data-param]');
    for (var j = 0; j < ranges.length; j++) {
      ranges[j].addEventListener('input', function() {
        var parts = this.getAttribute('data-param').split(':');
        var fx = parts[0], param = parts[1];
        var val = this.tagName === 'SELECT' ? this.value : parseFloat(this.value);
        effectState[fx][param] = val;

        var display = document.querySelector('[data-display="' + fx + ':' + param + '"]');
        if (display) {
          if (param === 'semitones') display.textContent = val + ' st';
          else if (param === 'mix' || param === 'amount') display.textContent = Math.round(val) + '%';
          else if (param === 'freq') display.textContent = val + ' Hz';
        }

        if (fx === 'reverb' && param === 'type' && audioCtx) {
          effectState.reverb.ir = E.generateIR(val, audioCtx.sampleRate);
        }
      });
    }
  }

  function toggleMic() {
    if (running) stopAudio();
    else startAudio();
  }

  function startAudio() {
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
      .then(function(s) {
        stream = s;
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        sourceNode = audioCtx.createMediaStreamSource(stream);

        analyserNode = audioCtx.createAnalyser();
        analyserNode.fftSize = A.FFT_SIZE;
        analyserNode.smoothingTimeConstant = 0.6;
        sourceNode.connect(analyserNode);

        monitorNode = audioCtx.createGain();
        monitorNode.gain.value = document.getElementById('monitor-cb').checked ? 1 : 0;
        sourceNode.connect(monitorNode);
        monitorNode.connect(audioCtx.destination);

        effectState.reverb.ir = E.generateIR(effectState.reverb.type, audioCtx.sampleRate);

        running = true;
        voiceStats.reset();
        updateUI(true);
        tick();
      })
      .catch(function(err) {
        console.error('Mic access denied:', err);
      });
  }

  function stopAudio() {
    running = false;
    if (sourceNode) sourceNode.disconnect();
    if (monitorNode) monitorNode.disconnect();
    if (stream) stream.getTracks().forEach(function(t) { t.stop(); });
    if (audioCtx) audioCtx.close();
    audioCtx = null;
    updateUI(false);
  }

  function toggleMonitor() {
    if (monitorNode) {
      monitorNode.gain.value = this.checked ? 1 : 0;
    }
  }

  function updateUI(on) {
    var btn = document.getElementById('mic-btn');
    btn.className = on ? 'mic-on' : 'mic-off';
    btn.querySelector('.mic-label').textContent = on ? 'Stop' : 'Start';
  }

  var timeDomain = null;
  var freqDomain = null;

  function tick() {
    if (!running) return;
    requestAnimationFrame(tick);

    var bufLen = analyserNode.fftSize;
    if (!timeDomain || timeDomain.length !== bufLen) {
      timeDomain = new Float32Array(bufLen);
      freqDomain = new Float32Array(analyserNode.frequencyBinCount);
    }

    analyserNode.getFloatTimeDomainData(timeDomain);
    analyserNode.getFloatFrequencyData(freqDomain);

    var sampleRate = audioCtx.sampleRate;
    var now = performance.now();

    var pitch = A.detectPitch(timeDomain, sampleRate);
    pitchRenderer.push(pitch);
    pitchRenderer.draw();

    var note = A.hzToNote(pitch);
    var readout = document.getElementById('pitch-readout');
    if (pitch > 0) {
      readout.textContent = note.name + note.octave + ' ' + Math.round(pitch) + ' Hz';
    } else {
      readout.textContent = '— Hz';
    }

    spectrogramRenderer.push(freqDomain);

    var formants = A.detectFormants(timeDomain, sampleRate);
    formantRenderer.push(formants.f1, formants.f2);
    formantRenderer.draw();
    var fReadout = document.getElementById('formant-readout');
    if (formants.f1 > 0) {
      fReadout.textContent = 'F1: ' + Math.round(formants.f1) + '  F2: ' + Math.round(formants.f2);
    } else {
      fReadout.textContent = 'F1: —  F2: —';
    }

    var harmonics = A.computeHarmonics(freqDomain, pitch, sampleRate, A.FFT_SIZE);
    harmonicsRenderer.update(harmonics);
    harmonicsRenderer.draw();
    if (harmonics.length > 1) {
      var fundamental = harmonics[0].db;
      var noiseFloor = -80;
      var hnr = fundamental - noiseFloor;
      document.getElementById('harmonics-readout').textContent = 'HNR: ' + Math.round(hnr) + ' dB';
    }

    var db = A.computeRMSdB(timeDomain);
    envelopeRenderer.push(db);
    envelopeRenderer.draw();
    document.getElementById('envelope-readout').textContent = (db > -60 ? Math.round(db) : '—') + ' dB';

    var rms = A.computeRMS(timeDomain);
    voiceStats.update(pitch, rms, now);
    var stats = voiceStats.getStats(now);
    document.getElementById('stat-rate').textContent = stats.rate > 0 ? stats.rate.toFixed(1) : '—';
    document.getElementById('stat-range').textContent = stats.range > 0 ? stats.range.toFixed(1) : '—';
    document.getElementById('stat-jitter').textContent = stats.jitter > 0 ? stats.jitter.toFixed(1) : '—';
    document.getElementById('stat-shimmer').textContent = stats.shimmer > 0 ? stats.shimmer.toFixed(1) : '—';
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
