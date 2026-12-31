// Minimalist inline SVG icons (stroke-based, 24x24 viewBox) used across
// the sidebar and views. Kept as plain strings so no build step or icon
// font dependency is needed.

const stroke = 'stroke="currentColor" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"'

export const icons = {
  projects: `<svg viewBox="0 0 24 24" ${stroke}><rect x="3.5" y="5.5" width="17" height="14" rx="2.5"/><path d="M3.5 9.5h17"/><path d="M8 3.5v3M16 3.5v3"/></svg>`,

  terminal: `<svg viewBox="0 0 24 24" ${stroke}><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M7.5 9.5l3 2.5-3 2.5"/><path d="M12.5 14.5h4"/></svg>`,

  sqlite: `<svg viewBox="0 0 24 24" ${stroke}><ellipse cx="12" cy="6" rx="7.5" ry="2.8"/><path d="M4.5 6v12c0 1.5 3.3 2.8 7.5 2.8s7.5-1.3 7.5-2.8V6"/><path d="M4.5 12c0 1.5 3.3 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/></svg>`,

  json: `<svg viewBox="0 0 24 24" ${stroke}><path d="M8 4.5c-2 0-2.5 1-2.5 2.5v3c0 1-.5 2-2 2 1.5 0 2 1 2 2v3c0 1.5.5 2.5 2.5 2.5"/><path d="M16 4.5c2 0 2.5 1 2.5 2.5v3c0 1 .5 2 2 2-1.5 0-2 1-2 2v3c0 1.5-.5 2.5-2.5 2.5"/></svg>`,

  monitor: `<svg viewBox="0 0 24 24" ${stroke}><rect x="3.5" y="4.5" width="17" height="12" rx="2"/><path d="M8 20.5h8M12 16.5v4"/><path d="M6.5 13l2.5-4 2.5 3 2.5-5 3.5 6"/></svg>`,

  settings: `<svg viewBox="0 0 24 24" ${stroke}><circle cx="12" cy="12" r="3.2"/><path d="M12 3.5v2M12 18.5v2M20.5 12h-2M5.5 12h-2M17.7 6.3l-1.4 1.4M7.7 16.3l-1.4 1.4M17.7 17.7l-1.4-1.4M7.7 7.7L6.3 6.3"/></svg>`,

  sun: `<svg viewBox="0 0 24 24" ${stroke}><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M21.5 12h-2M4.5 12h-2M18.4 5.6l-1.4 1.4M7 17l-1.4 1.4M18.4 18.4L17 17M7 7 5.6 5.6"/></svg>`,

  moon: `<svg viewBox="0 0 24 24" ${stroke}><path d="M20 14.2A8.5 8.5 0 1 1 9.8 4a7 7 0 0 0 10.2 10.2Z"/></svg>`,

  system: `<svg viewBox="0 0 24 24" ${stroke}><rect x="3.5" y="4.5" width="17" height="11" rx="2"/><path d="M8.5 19.5h7M12 15.5v4"/></svg>`,

  folder: `<svg viewBox="0 0 24 24" ${stroke}><path d="M3.5 7.2c0-1 .8-1.7 1.7-1.7h4l1.8 2h7.8c1 0 1.7.8 1.7 1.7v9.1c0 1-.8 1.7-1.7 1.7H5.2c-1 0-1.7-.8-1.7-1.7Z"/></svg>`,

  pencil: `<svg viewBox="0 0 24 24" ${stroke}><path d="M4 20l.9-3.9L15.6 4.4a1.6 1.6 0 0 1 2.3 0l1.7 1.7a1.6 1.6 0 0 1 0 2.3L8.9 19.1Z"/><path d="M14.3 6.1l3.6 3.6"/></svg>`,

  trash: `<svg viewBox="0 0 24 24" ${stroke}><path d="M5 7.5h14"/><path d="M9.5 7.5V5.8c0-.7.6-1.3 1.3-1.3h2.4c.7 0 1.3.6 1.3 1.3v1.7"/><path d="M7 7.5l.8 11c.1 1 1 1.8 2 1.8h4.4c1 0 1.9-.8 2-1.8l.8-11"/></svg>`,

  plus: `<svg viewBox="0 0 24 24" ${stroke}><path d="M12 5v14M5 12h14"/></svg>`,

  chevronRight: `<svg viewBox="0 0 24 24" ${stroke}><path d="M9 5.5l6.5 6.5-6.5 6.5"/></svg>`,

  chevronDown: `<svg viewBox="0 0 24 24" ${stroke}><path d="M5.5 9l6.5 6.5L18.5 9"/></svg>`,

  arrowLeft: `<svg viewBox="0 0 24 24" ${stroke}><path d="M19 12H5"/><path d="M11 6l-6 6 6 6"/></svg>`,

  database: `<svg viewBox="0 0 24 24" ${stroke}><ellipse cx="12" cy="6" rx="7.5" ry="2.8"/><path d="M4.5 6v12c0 1.5 3.3 2.8 7.5 2.8s7.5-1.3 7.5-2.8V6"/><path d="M4.5 12c0 1.5 3.3 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/></svg>`,

  file: `<svg viewBox="0 0 24 24" ${stroke}><path d="M7 3.5h7l3.5 3.5v13.5H7Z"/><path d="M14 3.5V7h3.5"/></svg>`,

  download: `<svg viewBox="0 0 24 24" ${stroke}><path d="M12 5.5v10"/><path d="M7.5 11l4.5 4.5 4.5-4.5"/><path d="M5 17.5v1.3c0 1 .8 1.7 1.7 1.7h10.6c1 0 1.7-.8 1.7-1.7v-1.3"/></svg>`,
  upload: `<svg viewBox="0 0 24 24" ${stroke}><path d="M12 15.5V5.5"/><path d="M7.5 10l4.5-4.5 4.5 4.5"/><path d="M5 17.5v1.3c0 1 .8 1.7 1.7 1.7h10.6c1 0 1.7-.8 1.7-1.7v-1.3"/></svg>`,

  bolt: `<svg viewBox="0 0 24 24" ${stroke}><path d="M13 3 5 13.5h5.5L11 21l8-10.5h-5.5Z"/></svg>`,

  play: `<svg viewBox="0 0 24 24" ${stroke}><path d="M7 5.2c0-.9 1-1.5 1.8-1l10 7.3c.7.5.7 1.6 0 2.1l-10 7.3c-.8.5-1.8-.1-1.8-1Z"/></svg>`,

  stopCircle: `<svg viewBox="0 0 24 24" ${stroke}><rect x="7.5" y="7.5" width="9" height="9" rx="1.5"/><circle cx="12" cy="12" r="9"/></svg>`,

  rocket: `<svg viewBox="0 0 24 24" ${stroke}><path d="M12 15c3-1 5.5-4 6-9-5 .5-8 3-9 6"/><path d="M9 12l-3.5 1L4 17l4-1.5"/><path d="M12 15l1 3.5-4 4-1-3.5"/><circle cx="14" cy="10" r="1.3"/></svg>`,

  wrench: `<svg viewBox="0 0 24 24" ${stroke}><path d="M15.5 5.5a4 4 0 0 0-5.3 4.9L4.5 16c-.7.7-.7 1.8 0 2.5s1.8.7 2.5 0l5.6-5.7a4 4 0 0 0 4.9-5.3l-2.6 2.6-2.1-.5-.5-2.1Z"/></svg>`,

  refreshCw: `<svg viewBox="0 0 24 24" ${stroke}><path d="M19 7.5A7.5 7.5 0 0 0 6 6.1M5 4.5v3h3"/><path d="M5 16.5a7.5 7.5 0 0 0 13 1.4M19 19.5v-3h-3"/></svg>`,

  archiveBox: `<svg viewBox="0 0 24 24" ${stroke}><rect x="3.5" y="5" width="17" height="4" rx="1"/><path d="M4.5 9v8.3c0 1 .8 1.7 1.7 1.7h11.6c1 0 1.7-.8 1.7-1.7V9"/><path d="M9.5 13h5"/></svg>`,

  beaker: `<svg viewBox="0 0 24 24" ${stroke}><path d="M9.5 3.5h5M10 3.5v6.3L5.3 18a1.6 1.6 0 0 0 1.4 2.5h10.6a1.6 1.6 0 0 0 1.4-2.5L14 9.8V3.5"/><path d="M7.8 15.5h8.4"/></svg>`,
  clock: `<svg viewBox="0 0 24 24" ${stroke}><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>`,
  power: `<svg viewBox="0 0 24 24" ${stroke}><path d="M12 3.5v7.5"/><path d="M7.3 6.3a7.5 7.5 0 1 0 9.4 0"/></svg>`,
  globe: `<svg viewBox="0 0 24 24" ${stroke}><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.3 3.6 5.2 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.2-3.6-8.5s1.2-6.2 3.6-8.5Z"/></svg>`,
  alertTriangle: `<svg viewBox="0 0 24 24" ${stroke}><path d="M12 4.5 2.5 20h19Z"/><path d="M12 10v4.5"/><path d="M12 17.3h.01"/></svg>`
}

/**
 * Returns the raw SVG markup for a given icon name, or an empty string
 * if unknown (fails closed/visually rather than throwing).
 * @param {keyof typeof icons} name
 */
export function icon(name) {
  return icons[name] ?? ''
}
