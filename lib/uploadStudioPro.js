export const MUSICAL_KEYS = [
  "C min", "C# min", "D min", "D# min", "E min", "F min",
  "F# min", "G min", "G# min", "A min", "A# min", "B min",
  "C maj", "Db maj", "D maj", "Eb maj", "E maj", "F maj",
  "Gb maj", "G maj", "Ab maj", "A maj", "Bb maj", "B maj"
];

export const LICENCE_PRESETS = {
  starter: {
    mp3_lease:      { enabled: true, price_ngn: 15000, max_sales: null },
    wav_lease:      { enabled: true, price_ngn: 35000, max_sales: 1 },
    trackout_lease: { enabled: true, price_ngn: 75000, max_sales: 1 },
    exclusive:      { enabled: true, price_ngn: 250000, max_sales: 1 }
  },
  budget: {
    mp3_lease:      { enabled: true, price_ngn: 5000, max_sales: null },
    wav_lease:      { enabled: true, price_ngn: 15000, max_sales: 1 },
    trackout_lease: { enabled: false, price_ngn: 0, max_sales: null },
    exclusive:      { enabled: false, price_ngn: 0, max_sales: null }
  }
};

export function hasActiveProSubscription(subscription) {
  if (!subscription) return false;
  const notExpired =
    !subscription.current_period_end ||
    new Date(subscription.current_period_end).getTime() > Date.now();
  return subscription.plan_id === "pro" && subscription.status === "active" && notExpired;
}

function assertProAccess(subscription, isAdmin = false) {
  if (!isAdmin && !hasActiveProSubscription(subscription)) {
    throw new Error("BPM, Key, and Licence generators require an active Producer Pro subscription.");
  }
}

export async function detectBpmPro(file, subscription, fallbackGenre = "Afrobeats", isAdmin = false) {
  assertProAccess(subscription, isAdmin);

  const defaults = { Amapiano: 112, Afrobeats: 104, "Boom Bap": 92, Trap: 142 };
  const fallback = defaults[fallbackGenre] ?? 120;

  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx || !file) return fallback;

    const ctx = new AudioCtx();
    const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
    await ctx.close();

    const channel = buffer.getChannelData(0);
    const sampleRate = buffer.sampleRate;
    const hop = Math.max(1, Math.floor(sampleRate / 200));
    const energies = [];

    for (let i = 0; i < channel.length - hop; i += hop) {
      let sum = 0;
      for (let j = 0; j < hop; j++) sum += channel[i + j] * channel[i + j];
      energies.push(Math.sqrt(sum / hop));
    }

    const peaks = [];
    for (let i = 1; i < energies.length - 1; i++) {
      if (energies[i] > energies[i - 1] && energies[i] > energies[i + 1] && energies[i] > 0.08) {
        peaks.push((i * hop) / sampleRate);
      }
    }

    const scores = new Map();
    for (let i = 0; i < peaks.length; i++) {
      for (let j = i + 1; j < Math.min(i + 12, peaks.length); j++) {
        const dt = peaks[j] - peaks[i];
        if (dt <= 0) continue;
        let bpm = 60 / dt;
        while (bpm < 70) bpm *= 2;
        while (bpm > 175) bpm /= 2;
        const bucket = Math.round(bpm);
        scores.set(bucket, (scores.get(bucket) || 0) + 1);
      }
    }

    let bestBpm = fallback;
    let bestScore = 0;
    for (const [bpm, score] of scores.entries()) {
      if (score > bestScore) {
        bestScore = score;
        bestBpm = bpm;
      }
    }
    return bestBpm;
  } catch {
    return fallback;
  }
}

export function generateKeyPro(subscription, preferMinor = true, isAdmin = false) {
  assertProAccess(subscription, isAdmin);
  const pool = preferMinor ? MUSICAL_KEYS.filter(k => k.endsWith("min")) : MUSICAL_KEYS;
  return pool[Math.floor(Math.random() * pool.length)];
}

export function buildLicenseRowsPro(productId, subscription, presetKey = "starter") {
  assertProAccess(subscription);
  const preset = LICENCE_PRESETS[presetKey] || LICENCE_PRESETS.starter;
  return Object.entries(preset)
    .filter(([, cfg]) => cfg.enabled)
    .map(([license_type, cfg]) => ({
      product_id: productId,
      license_type,
      price_kobo: Math.round(Number(cfg.price_ngn) * 100),
      max_sales: cfg.max_sales,
      sold_count: 0,
      is_active: true
    }));
}
