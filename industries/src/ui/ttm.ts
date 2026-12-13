import {
  HistogramSeries, LineSeries, type IChartApi,
} from 'lightweight-charts';
import { ttmDotRadius, ttmSqueezeColor } from '../shared/ttm-squeeze.ts';
import type { TtmData } from './chart.ts';

/** Shared full-size and miniature rendering. Separate dot series also work on LWC 5.0. */
export function addTtmPane(
  chart: IChartApi, data: TtmData, pane: number, mini = false, theme: 'dark' | 'light' = 'dark',
) {
  const hist = chart.addSeries(HistogramSeries, {
    base: 0, priceLineVisible: false, lastValueVisible: false,
    priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
  }, pane);
  hist.setData(data.points.filter((p) => p.momentum !== null).map((p) => ({
    time: p.d, value: p.momentum!, color: p.color!,
  })));
  const dotsByState = [0, 1, 2, 3].map((state) => {
    const dots = chart.addSeries(LineSeries, {
      color: ttmSqueezeColor(state, theme), lineVisible: false,
      pointMarkersVisible: true, pointMarkersRadius: ttmDotRadius(6, mini),
      priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
    }, pane);
    dots.setData(data.points.filter((p) => p.squeeze === state).map((p) => ({ time: p.d, value: 0 })));
    return dots;
  });
  const timeScale = chart.timeScale();
  const sizeDots = () => {
    const radius = ttmDotRadius(timeScale.options().barSpacing, mini);
    for (const dots of dotsByState) dots.applyOptions({ pointMarkersRadius: radius });
  };
  timeScale.subscribeVisibleLogicalRangeChange(sizeDots);
  sizeDots();
}
