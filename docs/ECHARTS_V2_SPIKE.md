# ECharts 6 `?chart=v2` spike (#39)

Opt-in preview of the timeline chart on Apache ECharts 6, reachable with `?chart=v2`.
Without the flag the page renders the existing hand-rolled SVG `MarketTimeline` and never downloads ECharts.

## What it proves

| Need | How the spike does it |
| --- | --- |
| Lazy, tree-shaken ECharts | `React.lazy` + `Suspense` in `src/App.tsx`; `echarts/core` with only `LineChart`, `ScatterChart`, `CustomChart`, `Grid`, `DataZoom`, `MarkArea`, `MarkLine`, `Tooltip`, `LabelLayout` and `CanvasRenderer` registered |
| Touch pinch and drag zoom | inside `dataZoom` (`zoomOnMouseWheel`, `moveOnMouseMove`, `moveOnMouseWheel: false`), a slider, and zoom in / out / reset buttons; the chart wrapper is `touch-action: pan-y` so vertical page scroll still works on tablets |
| New York `ET` axis | the x axis plots ET wall-clock ms on a UTC time axis (`src/lib/et-ticks.ts`), so ticks fall on New York midnights for every reader and CI runner, including 23 h / 25 h DST days; the axis name and window label say `EST`, `EDT` or `EST/EDT` |
| `Group` span lanes | one lane per category group; consecutive lane events within 3 days are drawn as span bars (custom series). This is a stand-in until the sheet's `Group` / span columns land with Schema v17 (#36) |
| No stacked labels | `labelLayout: { hideOverlap: true }`, truncated label width, and progressive density: `pickVisibleMarkers` keeps the most important events for the chart width and zoom window, so zooming in reveals quieter events |
| Time-span highlight + Today | `markArea` over the selected event's New York day (or the busiest Group span) and a dashed `Today` `markLine` |
| Inline detail | tapping a marker docks a card directly under the chart axis, scrolled into view, with an expand chevron (`aria-expanded`) for the full summary, who benefits, BTC moves and up to 4 sources |
| Accessibility | a visually-hidden `<ol>` mirrors the visible markers as buttons (time in ET, title, lane, upcoming flag); each carries its pixel position (`data-x`/`data-y`) for deterministic Playwright taps |
| Palette | `['#0F766E', '#2546A6', '#475569', '#0D9488', '#3B82F6', '#64748B']`; shape (diamond / triangle / circle) encodes impact direction and dash patterns mark lanes and upcoming events, so nothing relies on red/green |

## Bundle (`vite build`)

| Chunk | Size | gzip |
| --- | --- | --- |
| `MarketTimelineV2Spike-*.js` (lazy: ECharts + spike) | 614.3 kB | 207.5 kB |
| `chart-v2-svg-renderer-*.js` (only with `&renderer=svg`) | 19.9 kB | 8.4 kB |
| `index-*.js` (default page) | 359.9 kB | 103.7 kB (+2.8 kB / +1.1 kB gzip vs `main` for the flag, lazy import and fallback) |

## SVG vs Canvas renderer

Measured locally with headless Chromium against the built production server, 5 loads each, medians.
First render is `setOption` to the first `finished` event (`data-render-ms` on the chart host).
Wheel-zoom steps were dominated by Playwright round trips (about 50 ms per step for both renderers), so they only show that neither renderer stalls.

| Viewport | Renderer | First render | Chart DOM |
| --- | --- | --- | --- |
| tablet 720×900 | Canvas | 12.2 ms | 1 canvas |
| tablet 720×900 | SVG | 60.3 ms | ~140 SVG nodes |
| mobile 390×844 | Canvas | 10.4 ms | 1 canvas |
| mobile 390×844 | SVG | 11.5 ms | ~120 SVG nodes |

Reproduce with `?chart=v2&renderer=svg` (the SVG renderer loads on demand).

**Recommendation: Canvas + the accessible DOM mirror.** Canvas renders as fast or faster, keeps the DOM small while zooming on a tablet, and scales as #36/#37 add rows. ECharts' SVG output has no semantic labels, so it would still need the mirror for assistive tech, and Playwright assertions on generated SVG paths are brittle. The mirror gives deterministic test hooks (event id + pixel position) for either renderer.

## Tests

- Unit: `tests/et-ticks.test.ts` (offsets, DST day lengths, wall-clock round trip, tick labels) and `tests/chart-v2.test.ts` (flag, palette, lanes, spans, marker density, zoom maths, escaping).
- Playwright: `tests/chart-v2.spec.ts` at tablet and mobile: the default page never fetches the spike chunk; `?chart=v2` renders the canvas, `pan-y`, ET labels and mirror with no console or page errors; zoom buttons, wheel zoom and drag pan move the window; tapping a marker docks the card in view below the axis and the chevron expands it; the mirror works from the keyboard; the SVG benchmark mode loads.

## Not in this spike

Multi-ticker series and benchmarks (#38/#41), real `Group` spans and short descriptions from Schema v17 (#36), and the cutover that retires the SVG chart (#42, with ADR-008/009).
