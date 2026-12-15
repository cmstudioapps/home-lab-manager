// Thin wrapper around uPlot for a single small, theme-matched line
// chart used by the monitor view. Keeps uPlot specifics (series config,
// axis formatting, resize) out of monitor-view.js.

import uPlot from 'uplot/dist/uPlot.esm.js'
import 'uplot/dist/uPlot.min.css'

/**
 * @param {{
 *   title: string,
 *   seriesLabels: string[],
 *   seriesColors: string[],
 *   valueFormatter?: (v: number) => string,
 *   maxPoints: number
 * }} options
 */
export function createMetricChart({ title, seriesLabels, seriesColors, valueFormatter, maxPoints }) {
  const card = document.createElement('div')
  card.className = 'card metric-chart-card'

  const titleEl = document.createElement('div')
  titleEl.className = 'metric-chart-card__title'
  titleEl.textContent = title
  card.appendChild(titleEl)

  const host = document.createElement('div')
  host.className = 'metric-chart-card__canvas-host'
  card.appendChild(host)

  const fmt = valueFormatter || ((v) => (v == null ? '' : String(Math.round(v))))

  /** @type {import('uplot') | null} */
  let plot = null

  function readCssColor(varName, fallback) {
    const val = getComputedStyle(document.body).getPropertyValue(varName).trim()
    return val || fallback
  }

  function buildOptions(width) {
    const textColor = readCssColor('--color-text-secondary', '#6e6e73')
    const gridColor = readCssColor('--color-border', 'rgba(0,0,0,0.08)')

    const series = [{}]
    for (let i = 0; i < seriesLabels.length; i++) {
      series.push({
        label: seriesLabels[i],
        stroke: seriesColors[i],
        width: 2,
        points: { show: false },
        value: (_u, v) => (v == null ? '--' : fmt(v))
      })
    }

    return {
      width: width || host.clientWidth || 300,
      height: 160,
      pxAlign: false,
      cursor: { show: true, points: { show: false } },
      legend: { show: true },
      scales: { x: { time: false } },
      axes: [
        {
          stroke: textColor,
          grid: { stroke: gridColor, width: 1 },
          ticks: { show: false },
          values: () => []
        },
        {
          stroke: textColor,
          grid: { stroke: gridColor, width: 1 },
          ticks: { show: false },
          values: (_u, vals) => vals.map(fmt)
        }
      ],
      series
    }
  }

  function ensurePlot() {
    if (plot) return plot
    const xs = Array.from({ length: maxPoints }, (_, i) => i)
    const data = [xs, ...seriesLabels.map(() => new Array(maxPoints).fill(null))]
    plot = new uPlot(buildOptions(), data, host)
    return plot
  }

  /**
   * Replaces chart data from parallel arrays: one x array (sample
   * index) and one array per series (same length as seriesLabels).
   * @param {number[]} xs
   * @param {number[][]} seriesArrays
   */
  function setData(xs, seriesArrays) {
    const p = ensurePlot()
    p.setData([xs, ...seriesArrays])
  }

  /** Re-reads CSS custom properties and rebuilds the chart (theme change). */
  function refreshTheme() {
    if (!plot) return
    const data = plot.data
    plot.destroy()
    plot = new uPlot(buildOptions(host.clientWidth), data, host)
  }

  function resize() {
    if (!plot) return
    const width = host.clientWidth
    if (width > 0) plot.setSize({ width, height: 160 })
  }

  function destroy() {
    if (plot) {
      plot.destroy()
      plot = null
    }
  }

  const resizeObserver = new ResizeObserver(() => resize())
  resizeObserver.observe(host)

  const originalDestroy = destroy
  function destroyAll() {
    resizeObserver.disconnect()
    originalDestroy()
  }

  return { element: card, setData, refreshTheme, destroy: destroyAll }
}
