/**
 * Zanger Volume Ratio (ZVR) for end-of-day bar series.
 *
 * The reference Pine script (`references/Zanger Volume Ratio V3.txt`) measures
 * intraday cumulative volume against the same time-of-day average over the
 * previous sessions. The dashboard only has EOD bars, so this port keeps the
 * same idea at daily resolution: today's volume divided by the average volume
 * of the preceding sessions.
 *
 * The current session is deliberately excluded from its own denominator. That
 * keeps a 2x volume day at 200% instead of pulling it toward 100%, and matches
 * the "historical average" semantics of the reference.
 */
export const ZVR_SPEC = {
  lookbackDays: 30,
  dryOutPct: 60,
  lightPct: 85,
  highPct: 150,
  extremePct: 200,
} as const;

export type ZvrCategory = 'extreme' | 'high' | 'normal' | 'light' | 'dry-out';

export interface ZvrThresholds {
  dryOutPct: number;
  lightPct: number;
  highPct: number;
  extremePct: number;
}

export interface ZvrBar {
  /** Relative volume in percent of the prior-session average. */
  value: number;
  category: ZvrCategory;
}

export interface ZvrAlertState {
  /** Latest ZVR value, or null during warm-up / on a zero-volume session. */
  ratio: number | null;
  category: ZvrCategory | null;
  dryOut: boolean;
  light: boolean;
  high: boolean;
  extreme: boolean;
  /** Three High/Extreme bars followed by two Dry-Out bars within the window. */
  highDry: boolean;
  /** Three High/Extreme bars followed by two Light/Dry-Out bars within the window. */
  highLight: boolean;
  /** More than `highVolumeThreshold` High/Extreme bars in the lookback. */
  highVolumeWindow: boolean;
  /** At least `dryOutRows` consecutive Dry-Out bars at the end. */
  dryOutInARow: boolean;
}

export interface ZvrAlertOptions {
  lookbackDays?: number;
  thresholds?: ZvrThresholds;
  /** Trailing window for the high→dry and high→light sequences. */
  sequenceWindow?: number;
  /** Lookback for the high-volume window count. */
  highVolumeLookback?: number;
  /** A high-volume window requires more than this many High/Extreme bars. */
  highVolumeThreshold?: number;
  /** Number of trailing Dry-Out bars required for `dryOutInARow`. */
  dryOutRows?: number;
}

export const ZVR_ALERT_SPEC = {
  sequenceWindow: 20,
  highVolumeLookback: 30,
  highVolumeThreshold: 10,
  dryOutRows: 2,
} as const;

/** Classify a ZVR value using the reference script's threshold order. */
export function zvrCategory(
  value: number | null,
  thresholds: ZvrThresholds = ZVR_SPEC,
): ZvrCategory | null {
  if (value === null || !Number.isFinite(value)) return null;
  if (value >= thresholds.extremePct) return 'extreme';
  if (value >= thresholds.highPct) return 'high';
  if (value <= thresholds.dryOutPct) return 'dry-out';
  if (value <= thresholds.lightPct) return 'light';
  return 'normal';
}

/**
 * ZVR aligned 1:1 with `volumes`, with `null` until at least one prior session
 * with a positive volume is available.
 */
export function zvr(
  volumes: Array<number | null>,
  lookbackDays: number = ZVR_SPEC.lookbackDays,
): Array<number | null> {
  const out: Array<number | null> = new Array(volumes.length).fill(null);
  if (lookbackDays <= 0) return out;

  for (let i = 0; i < volumes.length; i += 1) {
    const current = volumes[i];
    if (current === null || current === undefined
      || !Number.isFinite(current) || current <= 0) continue;

    let sum = 0;
    let count = 0;
    const from = Math.max(0, i - lookbackDays);
    for (let j = from; j < i; j += 1) {
      const prior = volumes[j];
      if (prior === null || prior === undefined
        || !Number.isFinite(prior) || prior <= 0) continue;
      sum += prior;
      count += 1;
    }
    if (count === 0 || sum <= 0) continue;
    out[i] = (current / (sum / count)) * 100;
  }
  return out;
}

/** ZVR plus its threshold category. */
export function zvrBars(
  volumes: Array<number | null>,
  options: { lookbackDays?: number; thresholds?: ZvrThresholds } = {},
): Array<ZvrBar | null> {
  const values = zvr(volumes, options.lookbackDays ?? ZVR_SPEC.lookbackDays);
  const thresholds = options.thresholds ?? ZVR_SPEC;
  return values.map((value) => {
    if (value === null) return null;
    const category = zvrCategory(value, thresholds);
    return category === null ? null : { value, category };
  });
}

function isHigh(category: ZvrCategory | null): boolean {
  return category === 'high' || category === 'extreme';
}

function isLow(category: ZvrCategory | null, allowLight: boolean): boolean {
  return category === 'dry-out' || (allowLight && category === 'light');
}

/**
 * Latest ZVR value plus the screener-friendly alert flags.
 *
 * The sequence checks mirror the Pine reference: a run of three High/Extreme
 * bars must be followed by two low-volume bars inside the same trailing window.
 * Intervening bars are allowed, and a later isolated High bar does not reset
 * the last qualifying run.
 */
export function zvrAlertState(
  volumes: Array<number | null>,
  options: ZvrAlertOptions = {},
): ZvrAlertState {
  const lookbackDays = options.lookbackDays ?? ZVR_SPEC.lookbackDays;
  const thresholds = options.thresholds ?? ZVR_SPEC;
  const sequenceWindow = options.sequenceWindow ?? ZVR_ALERT_SPEC.sequenceWindow;
  const highVolumeLookback = options.highVolumeLookback ?? ZVR_ALERT_SPEC.highVolumeLookback;
  const highVolumeThreshold = options.highVolumeThreshold ?? ZVR_ALERT_SPEC.highVolumeThreshold;
  const dryOutRows = options.dryOutRows ?? ZVR_ALERT_SPEC.dryOutRows;

  const values = zvr(volumes, lookbackDays);
  const categories = values.map((value) => zvrCategory(value, thresholds));
  const last = categories.length - 1;
  const latestCategory = last >= 0 ? categories[last] : null;

  const sequence = (allowLight: boolean): boolean => {
    if (last < 0) return false;
    for (let d = last; d >= 1; d -= 1) {
      if (!isLow(categories[d], allowLight) || !isLow(categories[d - 1], allowLight)) continue;
      for (let e = d - 2; e >= 2; e -= 1) {
        if (!isHigh(categories[e]) || !isHigh(categories[e - 1]) || !isHigh(categories[e - 2])) continue;
        const start = e - 2;
        if (last - start < sequenceWindow) return true;
        break;
      }
    }
    return false;
  };

  const highVolumeStart = Math.max(0, last + 1 - highVolumeLookback);
  let highCount = 0;
  for (let i = highVolumeStart; i <= last; i += 1) {
    if (isHigh(categories[i])) highCount += 1;
  }

  let dryStreak = 0;
  for (let i = last; i >= 0; i -= 1) {
    if (categories[i] !== 'dry-out') break;
    dryStreak += 1;
  }

  return {
    ratio: last >= 0 ? values[last] : null,
    category: latestCategory,
    dryOut: latestCategory === 'dry-out',
    light: latestCategory === 'light',
    high: latestCategory === 'high',
    extreme: latestCategory === 'extreme',
    highDry: sequence(false),
    highLight: sequence(true),
    highVolumeWindow: highCount > highVolumeThreshold,
    dryOutInARow: dryStreak >= dryOutRows,
  };
}
