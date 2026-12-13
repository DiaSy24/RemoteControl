const paths = {
  screen: "M3 4h18v13H3z M8 21h8m-4-4v4",
  devices: "M10 17H2V5h16v3 M6 20h4 M14 11h8v11h-8z",
  stream: "M3 6h4m4 0h10M3 18h10m4 0h4 M7 4h4v4H7z M13 16h4v4h-4z",
  settings: "M10 2h4l1 3 3 1 2 0 2 4-2 2 2 3-2 3h-3l-2 1-1 3h-4l-1-3-3-1H4l-2-4 2-2-2-3 2-3h3l2-1z M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  copy: "M8 8h13v13H8z M4 16H3V3h13v1",
  eye: "M2 12Q12 -3 22 12Q12 27 2 12z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  pad: "M8 6h8q4 0 5 6l1 6q-1 4-6-2H8q-5 6-6 2l1-6q1-6 5-6z M6 11h4m-2-2v4m7-1h.1m2-2h.1",
  chart: "M5 20V10m7 10V4m7 16v-7",
  mouse: "M5 10a7 7 0 1 1 14 0v4a7 7 0 1 1-14 0z M12 6v4",
  keys: "M2 5h20v14H2z M6 9h.1m4 0h.1m4 0h.1m4 0h.1M8 15h8",
  exit: "M10 4H3v16h7m-1-8h12m-5-5 5 5-5 5",
  menu: "M4 7h16M4 12h16M4 17h16",
  full: "M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6",
  lock: "M5 10h14v11H5z M8 10V7a4 4 0 1 1 8 0v3m-4 4v3",
};
export function icon(name: keyof typeof paths): string {
  return `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
}

export function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
