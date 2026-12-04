import type { AssistSeries } from './types';

const WIDTH = 240;
const HEIGHT = 44;
const PAD_Y = 4;

/** A small line chart of the evidence behind a hint, e.g. lane offset over the last 20 s. */
export function Sparkline({ series }: { series: AssistSeries }) {
  const values = series.values.filter((value) => Number.isFinite(value));
  if (values.length < 2) return null;

  let min = Math.min(...values);
  let max = Math.max(...values);
  if (series.reference !== undefined) {
    min = Math.min(min, series.reference);
    max = Math.max(max, series.reference);
  }
  if (max - min < 1e-6) {
    max += 0.5;
    min -= 0.5;
  }
  const x = (index: number) => (index / (values.length - 1)) * WIDTH;
  const y = (value: number) => PAD_Y + (1 - (value - min) / (max - min)) * (HEIGHT - PAD_Y * 2);
  const points = values.map((value, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`).join(' ');
  const latest = values[values.length - 1];

  return (
    <figure className="assist-sparkline" aria-label={`${series.label}: ${values.length} recent samples, latest ${format(latest)} ${series.unit}`}>
      <figcaption>
        <span>{series.label}</span>
        <span className="assist-sparkline-latest">
          {format(latest)} {series.unit}
        </span>
      </figcaption>
      <div className="assist-sparkline-plot">
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
          {series.reference !== undefined ? (
            <line
              className="assist-sparkline-reference"
              x1={0}
              x2={WIDTH}
              y1={y(series.reference)}
              y2={y(series.reference)}
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
          <polyline className="assist-sparkline-line" points={points} vectorEffect="non-scaling-stroke" />
          <circle className="assist-sparkline-dot" cx={x(values.length - 1)} cy={y(latest)} r={2.5} />
        </svg>
        <div className="assist-sparkline-range" aria-hidden="true">
          <span>{format(max)}</span>
          <span>{format(min)}</span>
        </div>
      </div>
    </figure>
  );
}

function format(value: number): string {
  const magnitude = Math.abs(value);
  if (magnitude >= 100) return value.toFixed(0);
  if (magnitude >= 10) return value.toFixed(1);
  return value.toFixed(2).replace(/\.?0+$/, '') || '0';
}
