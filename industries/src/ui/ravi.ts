/**
 * RAVI custom series.
 *
 * The Pine source colors every bar of the stepline with the rainbow gradient
 * and paints a translucent long/short background. A standard line series can
 * only use one color, so this small custom series draws both parts itself.
 *
 * It intentionally has no runtime dependency on lightweight-charts: the same
 * module is imported by the React chart and bundled for the native viewer.
 */
import type {
  CustomData,
  CustomSeriesOptions,
  CustomSeriesPricePlotValues,
  CustomSeriesWhitespaceData,
  ICustomSeriesPaneRenderer,
  ICustomSeriesPaneView,
  PaneRendererCustomData,
  Time,
} from 'lightweight-charts';

export interface RaviSeriesData extends CustomData<Time> {
  value?: number | null;
  posState?: number;
  alert?: boolean;
}

export interface RaviSeriesOptions extends CustomSeriesOptions {
  backgroundUp: string;
  backgroundDown: string;
  alertBackground: string;
  lineWidth: number;
}

type DrawTarget = Parameters<ICustomSeriesPaneRenderer['draw']>[0];
type PriceConverter = Parameters<ICustomSeriesPaneRenderer['draw']>[1];

/** Mirrors lightweight-charts' custom-series defaults without importing it. */
export const RAVI_SERIES_DEFAULTS: RaviSeriesOptions = {
  title: '',
  visible: true,
  hitTestTolerance: 3,
  lastValueVisible: false,
  priceLineVisible: false,
  priceLineSource: 0,
  priceLineWidth: 1,
  priceLineColor: '',
  priceLineStyle: 2,
  baseLineVisible: true,
  baseLineWidth: 1,
  baseLineColor: '#B2B5BE',
  baseLineStyle: 0,
  priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
  color: '#5b8cff',
  backgroundUp: 'rgba(34,197,94,0.05)',
  backgroundDown: 'rgba(239,68,68,0.05)',
  alertBackground: 'rgba(245,158,11,0.10)',
  lineWidth: 3,
};

export function createRaviSeries(): ICustomSeriesPaneView<
  Time, RaviSeriesData, RaviSeriesOptions
> {
  let data: PaneRendererCustomData<Time, RaviSeriesData> = {
    bars: [],
    barSpacing: 1,
    visibleRange: null,
    conflationFactor: 1,
  };
  let options: RaviSeriesOptions = { ...RAVI_SERIES_DEFAULTS };

  const renderer: ICustomSeriesPaneRenderer = {
    draw(target: DrawTarget, priceConverter: PriceConverter): void {
      if (!data.bars.length) return;
      const { bars, barSpacing } = data;
      const width = Math.max(1, barSpacing / 2);
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        // Position background first, so the stepline stays crisp above it.
        for (const bar of bars) {
          const state = bar.originalData.posState ?? 0;
          if (!state) continue;
          context.fillStyle = state > 0 ? options.backgroundUp : options.backgroundDown;
          context.fillRect(bar.x - width, 0, width * 2, mediaSize.height);
        }
        for (const bar of bars) {
          if (!bar.originalData.alert) continue;
          context.fillStyle = options.alertBackground;
          context.fillRect(bar.x - width, 0, width * 2, mediaSize.height);
        }

        context.lineWidth = options.lineWidth;
        context.lineJoin = 'miter';
        context.lineCap = 'butt';
        let previous: { x: number; y: number; time: number } | null = null;
        for (const bar of bars) {
          const value = bar.originalData.value;
          if (value === null || value === undefined) {
            previous = null;
            continue;
          }
          const y = priceConverter(value);
          if (y === null) {
            previous = null;
            continue;
          }
          if (previous && bar.time === previous.time + 1) {
            // lightweight-charts moves the per-item color to `barColor` and
            // removes it from `originalData`.
            context.strokeStyle = bar.barColor || options.color;
            context.beginPath();
            context.moveTo(previous.x, previous.y);
            context.lineTo(bar.x, previous.y);
            context.lineTo(bar.x, y);
            context.stroke();
          }
          previous = { x: bar.x, y, time: bar.time };
        }
      });
    },
  };

  return {
    renderer: () => renderer,
    update(next, nextOptions): void {
      data = next;
      options = nextOptions;
    },
    priceValueBuilder(row): CustomSeriesPricePlotValues {
      const value = row.value;
      return value === null || value === undefined ? [] : [value];
    },
    isWhitespace(item): item is CustomSeriesWhitespaceData<Time> {
      return (item as RaviSeriesData).value === null
        || (item as RaviSeriesData).value === undefined;
    },
    defaultOptions(): RaviSeriesOptions {
      return { ...RAVI_SERIES_DEFAULTS };
    },
  };
}
