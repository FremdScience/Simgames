/** Original inline SVG icons for the toolbar. */
import type { JSX } from 'preact';

const P = (props: { children: JSX.Element | JSX.Element[] }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">{props.children}</svg>
);

export const Icons = {
  pan: () => <P><path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3" /></P>,
  query: () => <P><><circle cx="10.5" cy="10.5" r="6" /><path d="M15 15l5 5" /><path d="M10.5 8v3M10.5 13.2v.3" /></></P>,
  bulldoze: () => <P><><path d="M3 17h11l2-5h-5l-2-4H5v9" /><circle cx="6" cy="18.5" r="1.8" /><circle cx="12" cy="18.5" r="1.8" /><path d="M16 12l5 1v6h-4" /></></P>,
  road: () => <P><><path d="M8 3L4 21M16 3l4 18" /><path d="M12 4v2M12 9v2M12 14v2M12 19v1.5" /></></P>,
  land: () => <P><><path d="M2 19l6-8 4 5 3-4 7 7z" /><circle cx="17" cy="6" r="2" /></></P>,
  raise: () => <P><><path d="M3 20l6-7 4 4 3-3 5 6z" /><path d="M12 9V3M9 6l3-3 3 3" /></></P>,
  lower: () => <P><><path d="M3 20l6-7 4 4 3-3 5 6z" /><path d="M12 3v6M9 6l3 3 3-3" /></></P>,
  level: () => <P><><path d="M3 14h18" /><path d="M5 18h14M7 10h10" /></></P>,
  water: () => <P><><path d="M12 3c3 4.5 6 7.6 6 11a6 6 0 0 1-12 0c0-3.4 3-6.5 6-11z" /></></P>,
  trees: () => <P><><path d="M12 2l5 8h-3l4 6H6l4-6H7z" /><path d="M12 16v6" /></></P>,
  zone: () => <P><><path d="M3 9l9-5 9 5-9 5z" /><path d="M3 14l9 5 9-5" /><path d="M8 7.8l8 4.4M16 7.8l-8 4.4" /></></P>,
  power: () => <P><path d="M13 2L5 14h6l-1 8 8-12h-6z" /></P>,
  plop: () => <P><><path d="M4 21V9l5-3v15M9 21V4l7 3v14M16 21v-9l4 2v7" /><path d="M2 21h20" /></></P>,
  rotL: () => <P><><path d="M4 12a8 8 0 1 0 3-6.2" /><path d="M4 3v4h4" /></></P>,
  rotR: () => <P><><path d="M20 12a8 8 0 1 1-3-6.2" /><path d="M20 3v4h-4" /></></P>,
  zoomIn: () => <P><><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5l5 5M10.5 7.5v6M7.5 10.5h6" /></></P>,
  zoomOut: () => <P><><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5l5 5M7.5 10.5h6" /></></P>,
  undo: () => <P><><path d="M9 14l-5-5 5-5" /><path d="M4 9h10a6 6 0 0 1 0 12h-3" /></></P>,
  menu: () => <P><path d="M4 6h16M4 12h16M4 18h16" /></P>,
  save: () => <P><><path d="M5 3h11l3 3v15H5z" /><path d="M8 3v6h8V3M8 21v-7h8v7" /></></P>,
};
