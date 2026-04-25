// Mirrors the uipath.* tokens from tailwind.config.ts so we can use the same
// colors in inline SVG strokes, dynamic styles, etc. Keep in sync with the
// Tailwind config — these are the only two files holding brand colors.

export const uipath = {
  orange: "#FA4616",
  orangeDark: "#C2320C",
  orangeSoft: "#FFE7DE",
  ink: "#172125",
  navy: "#172125",
  navyLight: "#293940",
  slate: "#293940",
  muted: "#5C6C73",
  mutedSoft: "#7D9199",
  cloud: "#F0F9FC",
  line: "#D5E3E8",
  link: "#0079BF",
  linkDark: "#006CA6",
  success: "#31D263",
  warning: "#F5A623",
  danger: "#F5222D",
} as const;

export type UiPathColor = keyof typeof uipath;
