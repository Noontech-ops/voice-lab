# Voice Lab

Real-time voice analysis and transformation in the browser. No server, no signup — your audio never leaves the device.

**[Live Demo](https://noontech-ops.github.io/voice-lab)**

## What it does

Captures microphone input and runs six analysis panels at 60 fps:

| Panel | What it shows |
|---|---|
| **Pitch Contour** | Rolling fundamental frequency graph with auto-scaling range, note name + Hz readout |
| **Spectrogram** | Scrolling mel-scale heatmap of frequency energy over time |
| **Formant Map** | F1 vs F2 scatter plot overlaid on IPA vowel targets (10 cardinal vowels) |
| **Harmonic Series** | Bar chart of partial amplitudes up to the 16th harmonic, plus HNR estimate |
| **Volume Envelope** | dB-scale waveform with filled area, grid lines every 10 dB |
| **Voice Stats** | Syllable rate, pitch range (semitones), jitter (%), shimmer (%) |

Six real-time effects can be toggled independently:

- **Pitch Shift** — phase vocoder with overlap-add resynthesis, then linear interpolation resample to preserve duration
- **Formant Shift** — cepstral spectral envelope method: FFT → log magnitude → IFFT → lifter at quefrency 30 → FFT to get the envelope, then remaps fine structure under the shifted envelope
- **Harmonizer** — pitch-shifts a copy at a musical interval (3rd / 5th / octave) and mixes with the dry signal
- **Reverb** — synthetic impulse response (exponential decay + randomized early reflections) convolved in the time domain, with room / cathedral / cave presets
- **Robot** — ring modulation with a cosine carrier at a configurable frequency
- **Whisper** — STFT with per-bin phase randomization, interpolated against the original phase by the amount slider

## How the DSP works

### Pitch detection

YIN-style autocorrelation with cumulative mean normalized difference function. For each lag τ:

1. Compute the autocorrelation r(τ) = Σ x(n) · x(n+τ)
2. Compute the difference function d(τ) = r(0) + r(0) − 2·r(τ) (uses r(0) as the energy estimate for both halves, which avoids a second pass)
3. Normalize: d'(τ) = d(τ) · τ / Σ d(1..τ)
4. Find the first τ where d'(τ) dips below 0.1, then walk forward to the local minimum
5. Parabolic interpolation on the three samples around the best τ for sub-sample accuracy

Search range: 60–600 Hz. Signals below 0.01 RMS are treated as silence.

### Formant analysis

Levinson-Durbin LPC at order = floor(sampleRate/1000) + 2, capped at 20. Hamming-windowed input → autocorrelation → LPC coefficients → evaluate 1/|A(z)|² at 512 points → peak-pick for formant frequencies. Formants below 90 Hz or above 5 kHz are discarded.

### Phase vocoder

2048-point FFT with 75% overlap (hop = 512). Phase accumulation with unwrapping: for each bin, compute the expected phase advance k · 2π · hop / N, subtract from the measured phase delta, wrap the residual to [-π, π], and accumulate. Output hop scales with pitch ratio, then the stretched signal is linearly resampled back to the original duration.

### Cepstral formant shifting

FFT the frame → take log magnitude → IFFT to get the cepstrum → zero out quefrencies above 30 (the "lifter") → FFT to recover the smoothed spectral envelope. The fine structure (original / envelope) is remapped under the shifted envelope by reading the envelope at bin / ratio instead of bin.

## Running tests

```
node test.js
```

47 assertions covering pitch detection accuracy, FFT round-trip identity, LPC convergence, RMS/dB calculations, every effect's energy preservation, and voice stats tracking.

## Stack

- Vanilla JS — no frameworks, no build step
- Web Audio API (AnalyserNode for real-time frequency/time-domain data)
- Canvas 2D for all visualizations
- Custom FFT implementation (Cooley-Tukey radix-2 DIT with bit-reversal)

Zero dependencies. Opens as a static page from any web server.
