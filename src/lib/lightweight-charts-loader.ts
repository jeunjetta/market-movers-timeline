/**
 * Load the vendored Lightweight Charts standalone ESM build from this origin.
 * The path is a static file under `public/vendor/`; nothing is fetched from a CDN.
 */

export const LIGHTWEIGHT_CHARTS_VERSION = '5.4.0';
export const LIGHTWEIGHT_CHARTS_MODULE_PATH =
  '/vendor/lightweight-charts/lightweight-charts.standalone.production.mjs';

export interface LightweightChartsModule {
  createChart: (container: HTMLElement, options?: Record<string, unknown>) => LightweightChartApi;
  createSeriesMarkers: (
    series: LightweightSeriesApi,
    markers?: readonly Record<string, unknown>[]
  ) => LightweightMarkersApi;
  LineSeries: unknown;
  HistogramSeries: unknown;
  CrosshairMode: { Normal: number; Magnet: number; Hidden: number };
  LineStyle: { Solid: number; Dotted: number; Dashed: number };
  ColorType: { Solid: string };
  version: () => string;
}

export interface LightweightChartApi {
  addSeries: (
    definition: unknown,
    options?: Record<string, unknown>,
    paneIndex?: number
  ) => LightweightSeriesApi;
  removeSeries: (series: LightweightSeriesApi) => void;
  applyOptions: (options: Record<string, unknown>) => void;
  remove: () => void;
  timeScale: () => LightweightTimeScaleApi;
  priceScale?: (priceScaleId: string) => { applyOptions: (options: Record<string, unknown>) => void };
  panes?: () => Array<{ setHeight?: (height: number) => void }>;
  subscribeClick: (handler: (param: LightweightClickParam) => void) => void;
  unsubscribeClick: (handler: (param: LightweightClickParam) => void) => void;
  subscribeCrosshairMove: (handler: (param: LightweightClickParam) => void) => void;
  unsubscribeCrosshairMove: (handler: (param: LightweightClickParam) => void) => void;
}

export interface LightweightPriceLineApi {
  applyOptions: (options: Record<string, unknown>) => void;
}

export interface LightweightSeriesApi {
  setData: (data: readonly Record<string, unknown>[]) => void;
  applyOptions: (options: Record<string, unknown>) => void;
  priceToCoordinate: (price: number) => number | null;
  createPriceLine?: (options: Record<string, unknown>) => LightweightPriceLineApi;
  removePriceLine?: (line: LightweightPriceLineApi) => void;
}

export interface LightweightTimeScaleApi {
  setVisibleRange: (range: { from: number; to: number }) => void;
  getVisibleRange: () => { from: number; to: number } | null;
  fitContent: () => void;
  timeToCoordinate: (time: number) => number | null;
  subscribeVisibleTimeRangeChange: (
    handler: (range: { from: number; to: number } | null) => void
  ) => void;
  unsubscribeVisibleTimeRangeChange: (
    handler: (range: { from: number; to: number } | null) => void
  ) => void;
  scrollToPosition: (position: number, animated: boolean) => void;
}

export interface LightweightMarkersApi {
  setMarkers: (markers: readonly Record<string, unknown>[]) => void;
  detach: () => void;
}

export interface LightweightClickParam {
  time?: number;
  point?: { x: number; y: number };
  hoveredObjectId?: string | number;
}

let modulePromise: Promise<LightweightChartsModule> | null = null;

export function loadLightweightCharts(): Promise<LightweightChartsModule> {
  if (!modulePromise) {
    modulePromise = (async () => {
      // Fetch the committed file from this origin. A bare `import()` is rewritten
      // by Vite to `?import`, which 404s for a file served from `public/`.
      const response = await fetch(LIGHTWEIGHT_CHARTS_MODULE_PATH);
      if (!response.ok) {
        throw new Error(`Vendored Lightweight Charts failed to load (${response.status}).`);
      }
      const source = await response.text();
      const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      try {
        const loaded = (await import(/* @vite-ignore */ blobUrl)) as LightweightChartsModule;
        if (typeof loaded.createChart !== 'function') {
          throw new Error('Vendored Lightweight Charts module is missing createChart.');
        }
        return loaded;
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
    })();
  }
  return modulePromise;
}

/** Test-only: drop the cached module so a later load can retry. */
export function resetLightweightChartsLoader(): void {
  modulePromise = null;
}
