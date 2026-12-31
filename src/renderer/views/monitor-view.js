// Performance monitor view — Stage 9.
//
// A clean, minimalist monitoring page: a few summary cards (CPU, RAM,
// disk, network) + a small number of line charts (uPlot) for recent
// history + a compact top-processes table. Deliberately NOT a dense
// cockpit — only a handful of cards/charts are shown at once.
//
// All data comes from window.api.metrics.* (backed by
// src/main/modules/metrics/collector.js, which samples real host
// metrics via `systeminformation`). There is no simulated data here —
// every value rendered either came straight from a sample or is
// formatted/derived from one. Metrics unavailable on this machine
// (e.g. no temperature sensor) are shown as "indisponível", never
// invented.

import { createUrlMonitorsSection } from '../components/url-monitors-section.js';
import { createMetricChart } from '../components/metric-chart.js'

const MAX_CHART_POINTS = 120

function formatBytes(value) {
  if (value == null || Number.isNaN(value)) return null
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = value
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`
}

function formatRate(bytesPerSec) {
  const formatted = formatBytes(bytesPerSec)
  return formatted ? `${formatted}/s` : null
}

function formatPercent(value) {
  if (value == null || Number.isNaN(value)) return null
  return `${value.toFixed(1)}%`
}

/**
 * Builds a single summary card. `valueText` null means "unavailable" —
 * rendered honestly rather than as a fabricated 0/placeholder.
 */
function createMetricCard({ label }) {
  const card = document.createElement('div')
  card.className = 'card metric-card'

  const head = document.createElement('div')
  head.className = 'metric-card__head'
  const labelEl = document.createElement('span')
  labelEl.className = 'metric-card__label'
  labelEl.textContent = label
  head.appendChild(labelEl)
  card.appendChild(head)

  const valueEl = document.createElement('div')
  valueEl.className = 'metric-card__value'
  valueEl.textContent = '--'
  card.appendChild(valueEl)

  const subEl = document.createElement('div')
  subEl.className = 'metric-card__sub'
  card.appendChild(subEl)

  const barWrap = document.createElement('div')
  barWrap.className = 'metric-card__bar'
  const barFill = document.createElement('div')
  barFill.className = 'metric-card__bar-fill'
  barWrap.appendChild(barFill)
  card.appendChild(barWrap)

  /**
   * @param {{ valueText: string|null, subText?: string, percent?: number|null }} data
   */
  function update({ valueText, subText, percent }) {
    if (valueText == null) {
      valueEl.textContent = 'indisponível'
      valueEl.classList.add('metric-card__value--unavailable')
    } else {
      valueEl.textContent = valueText
      valueEl.classList.remove('metric-card__value--unavailable')
    }
    subEl.textContent = subText || ''

    if (typeof percent === 'number' && !Number.isNaN(percent)) {
      barWrap.style.display = ''
      barFill.style.width = `${Math.max(0, Math.min(100, percent))}%`
      barFill.classList.toggle('metric-card__bar-fill--warn', percent >= 85)
    } else {
      barWrap.style.display = 'none'
    }
  }

  return { element: card, update }
}

export function renderMonitorView() {
  const section = document.createElement('section')
  section.className = 'monitor'

  const header = document.createElement('div')
  header.className = 'view-header'
  header.innerHTML = `
    <div>
      <h1 class="view-header__title">Monitor</h1>
      <p class="view-header__subtitle">Métricas reais de CPU, memória, disco e rede desta máquina.</p>
    </div>
  `
  section.appendChild(header)

  // ---- Summary cards -----------------------------------------------
  const summary = document.createElement('div')
  summary.className = 'monitor__summary'
  const cpuCard = createMetricCard({ label: 'CPU' })
  const ramCard = createMetricCard({ label: 'Memória' })
  const diskCard = createMetricCard({ label: 'Disco' })
  const netCard = createMetricCard({ label: 'Rede' })
  const tempCard = createMetricCard({ label: 'Temperatura' })
  for (const c of [cpuCard, ramCard, diskCard, netCard, tempCard]) summary.appendChild(c.element)
  section.appendChild(summary)

  // ---- Charts --------------------------------------------------------
  const chartsGrid = document.createElement('div')
  chartsGrid.className = 'monitor__charts'

  function accentColor() {
    return getComputedStyle(document.body).getPropertyValue('--color-accent').trim() || '#0a84ff'
  }
  function dangerColor() {
    return getComputedStyle(document.body).getPropertyValue('--color-danger').trim() || '#ff3b30'
  }
  function secondaryColor() {
    return getComputedStyle(document.body).getPropertyValue('--color-text-tertiary').trim() || '#a1a1a6'
  }

  const cpuChart = createMetricChart({
    title: 'CPU (%)',
    seriesLabels: ['CPU %'],
    seriesColors: [accentColor()],
    valueFormatter: (v) => `${v.toFixed(0)}%`,
    maxPoints: MAX_CHART_POINTS
  })
  const ramChart = createMetricChart({
    title: 'Memória (%)',
    seriesLabels: ['RAM %', 'Swap %'],
    seriesColors: [accentColor(), dangerColor()],
    valueFormatter: (v) => `${v.toFixed(0)}%`,
    maxPoints: MAX_CHART_POINTS
  })
  const netChart = createMetricChart({
    title: 'Rede (KB/s)',
    seriesLabels: ['Download', 'Upload'],
    seriesColors: [accentColor(), secondaryColor()],
    valueFormatter: (v) => v.toFixed(0),
    maxPoints: MAX_CHART_POINTS
  })

  chartsGrid.appendChild(cpuChart.element)
  chartsGrid.appendChild(ramChart.element)
  chartsGrid.appendChild(netChart.element)
  section.appendChild(chartsGrid)

  // ---- Top processes table -------------------------------------------
  const procCard = document.createElement('div')
  procCard.className = 'card monitor__processes'
  const procTitle = document.createElement('div')
  procTitle.className = 'monitor__processes-title'
  procTitle.textContent = 'Principais processos (por CPU)'
  procCard.appendChild(procTitle)

  const table = document.createElement('table')
  table.className = 'process-table'
  table.innerHTML = `
    <thead>
      <tr>
        <th>PID</th>
        <th>Nome</th>
        <th class="process-table__num">CPU</th>
        <th class="process-table__num">Memória</th>
      </tr>
    </thead>
    <tbody></tbody>
  `
  procCard.appendChild(table)
  section.appendChild(procCard)
  const urlMonitors = createUrlMonitorsSection()
  section.appendChild(urlMonitors)
  const tbody = table.querySelector('tbody')

  function renderProcesses(topProcesses) {
    tbody.replaceChildren()
    if (!topProcesses || topProcesses.length === 0) {
      const tr = document.createElement('tr')
      tr.innerHTML = `<td colspan="4" class="monitor__unavailable-note">Lista de processos indisponível.</td>`
      tbody.appendChild(tr)
      return
    }
    for (const p of topProcesses) {
      const tr = document.createElement('tr')
      const cpuText = p.cpu != null ? `${p.cpu.toFixed(1)}%` : '--'
      const memText = p.memPercent != null ? `${p.memPercent.toFixed(1)}%` : '--'
      // Nome de processo vem do sistema operacional — texto, nunca
      // HTML (um processo chamado "<img onerror=...>" não pode virar
      // markup dentro da janela que tem a ponte IPC).
      const cells = [
        { className: 'process-table__name', text: p.pid ?? '--' },
        { text: p.name ?? '--' },
        { className: 'process-table__num', text: cpuText },
        { className: 'process-table__num', text: memText }
      ]
      for (const cell of cells) {
        const td = document.createElement('td')
        if (cell.className) td.className = cell.className
        td.textContent = String(cell.text)
        tr.appendChild(td)
      }
      tbody.appendChild(tr)
    }
  }

  // ---- History buffers for charts (bounded to MAX_CHART_POINTS) -----
  /** @type {number[]} */
  let xs = []
  /** @type {number[]} */
  let cpuSeries = []
  /** @type {number[]} */
  let ramSeries = []
  /** @type {number[]} */
  let swapSeries = []
  /** @type {number[]} */
  let netDownSeries = []
  /** @type {number[]} */
  let netUpSeries = []
  let sampleIndex = 0

  function pushBounded(arr, value) {
    arr.push(value)
    if (arr.length > MAX_CHART_POINTS) arr.shift()
  }

  function ingestSample(sample, { redrawCharts = true } = {}) {
    if (!sample) return

    // Summary cards.
    cpuCard.update({
      valueText: formatPercent(sample.cpu.currentLoad),
      percent: sample.cpu.currentLoad
    })
    ramCard.update({
      valueText: formatPercent(sample.ram.usedPercent),
      subText:
        sample.ram.used != null && sample.ram.total != null
          ? `${formatBytes(sample.ram.used)} / ${formatBytes(sample.ram.total)}`
          : '',
      percent: sample.ram.usedPercent
    })
    diskCard.update({
      valueText: formatPercent(sample.disk.usedPercent),
      subText:
        sample.disk.free != null && sample.disk.total != null
          ? `${formatBytes(sample.disk.free)} livres de ${formatBytes(sample.disk.total)}`
          : '',
      percent: sample.disk.usedPercent
    })
    const down = formatRate(sample.network.downRate)
    const up = formatRate(sample.network.upRate)
    netCard.update({
      valueText: down != null ? `↓ ${down}` : null,
      subText: up != null ? `↑ ${up}` : ''
    })
    tempCard.update({
      valueText: sample.temperature != null ? `${sample.temperature.toFixed(1)}°C` : null,
      subText: sample.temperature != null ? '' : 'Sensor não disponível nesta máquina'
    })

    renderProcesses(sample.topProcesses)

    // Chart history (bounded arrays, index-based x axis).
    pushBounded(xs, sampleIndex++)
    pushBounded(cpuSeries, sample.cpu.currentLoad)
    pushBounded(ramSeries, sample.ram.usedPercent)
    pushBounded(swapSeries, sample.ram.swapUsedPercent)
    pushBounded(netDownSeries, sample.network.downRate != null ? sample.network.downRate / 1024 : null)
    pushBounded(netUpSeries, sample.network.upRate != null ? sample.network.upRate / 1024 : null)

    if (redrawCharts) redrawAllCharts()
  }

  function redrawAllCharts() {
    cpuChart.setData(xs, [cpuSeries])
    ramChart.setData(xs, [ramSeries, swapSeries])
    netChart.setData(xs, [netDownSeries, netUpSeries])
  }

  function seedFromHistory(historySamples) {
    xs = []
    cpuSeries = []
    ramSeries = []
    swapSeries = []
    netDownSeries = []
    netUpSeries = []
    sampleIndex = 0
    const recent = historySamples.slice(-MAX_CHART_POINTS)
    for (const sample of recent) {
      ingestSample(sample, { redrawCharts: false })
    }
    redrawAllCharts()
  }

  // ---- Wire up live subscription + initial seed ----------------------
  let unsubscribeSample = () => {}
  let unsubscribeTheme = () => {}
  let disposed = false

  async function bootstrap() {
    try {
      const history = await window.api.metrics.getHistory()
      if (Array.isArray(history) && history.length > 0) {
        seedFromHistory(history)
      } else {
        const latest = await window.api.metrics.getLatest()
        if (latest) ingestSample(latest)
      }
    } catch (err) {
      console.error('metrics:getHistory/getLatest failed', err)
    }

    // Saiu do Monitor enquanto o bootstrap ainda esperava: não liga
    // o coletor depois do teardown já ter parado ele.
    if (disposed) return

    try {
      await window.api.metrics.start()
    } catch (err) {
      console.error('metrics:start failed', err)
    }

    if (disposed) {
      window.api.metrics.stop().catch(() => {})
      return
    }
    unsubscribeSample = window.api.metrics.onSample((sample) => ingestSample(sample))
  }

  unsubscribeTheme = window.api.theme.onChange(() => {
    requestAnimationFrame(() => {
      cpuChart.refreshTheme()
      ramChart.refreshTheme()
      netChart.refreshTheme()
    })
  })

  bootstrap()

  // Views are swapped wholesale (replaceChildren) with no unmount hook
  // in this app; detect our own removal from the DOM to tear down
  // subscriptions/charts instead of leaking them (same pattern as
  // terminal-view.js).
  const teardownObserver = new MutationObserver(() => {
    if (document.body.contains(section)) return
    teardownObserver.disconnect()
    disposed = true
    unsubscribeSample()
    unsubscribeTheme()
    // O coletor de métricas só serve a esta tela: sair do Monitor
    // para a amostragem (systeminformation a cada 2s) em vez de
    // deixar rodando pelo resto da sessão.
    window.api.metrics.stop().catch((err) => console.error('metrics:stop failed', err))
      if (urlMonitors.__dispose) urlMonitors.__dispose()
    cpuChart.destroy()
    ramChart.destroy()
    netChart.destroy()
  })
  teardownObserver.observe(document.getElementById('app'), { childList: true, subtree: true })

  return section
}
