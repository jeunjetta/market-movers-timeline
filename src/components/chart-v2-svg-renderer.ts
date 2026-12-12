/**
 * SVG renderer for the ECharts 6 spike benchmark (`?chart=v2&renderer=svg`, #39).
 * Its own module so it lands in a separate on-demand chunk; Canvas is the default.
 */
import { use } from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';

use(SVGRenderer);
