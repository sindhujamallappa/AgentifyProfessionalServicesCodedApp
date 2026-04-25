import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        uipath: {
          orange: '#FA4616',
          orangeDark: '#C2320C',
          orangeSoft: '#FFE7DE',
          ink: '#172125',
          navy: '#172125',
          navyLight: '#293940',
          slate: '#293940',
          muted: '#5C6C73',
          mutedSoft: '#7D9199',
          cloud: '#F0F9FC',
          line: '#D5E3E8',
          link: '#0079BF',
          linkDark: '#006CA6',
          success: '#31D263',
          warning: '#F5A623',
          danger: '#F5222D',
        },
        surface: 'rgb(var(--surface) / <alpha-value>)',
        canvas: 'rgb(var(--canvas) / <alpha-value>)',
        line2: 'rgb(var(--line2) / <alpha-value>)',
        body: 'rgb(var(--body) / <alpha-value>)',
        bodySoft: 'rgb(var(--body-soft) / <alpha-value>)',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(23, 33, 37, 0.06), 0 4px 16px rgba(23, 33, 37, 0.06)',
      },
      keyframes: {
        'flow-right': {
          '0%': { transform: 'translateX(-200%)', opacity: '0' },
          '20%': { opacity: '1' },
          '80%': { opacity: '1' },
          '100%': { transform: 'translateX(500%)', opacity: '0' },
        },
        'node-enter': {
          '0%': { transform: 'translateY(8px) scale(0.9)', opacity: '0' },
          '100%': { transform: 'translateY(0) scale(1)', opacity: '1' },
        },
        'cta-glow': {
          '0%, 100%': {
            'box-shadow': '0 0 0 0 rgba(250, 70, 22, 0.55), 0 2px 8px rgba(250, 70, 22, 0.25)',
          },
          '50%': {
            'box-shadow': '0 0 0 10px rgba(250, 70, 22, 0), 0 6px 18px rgba(250, 70, 22, 0.45)',
          },
        },
        'pipeline-pulse': {
          '0%, 100%': {
            'box-shadow': '0 0 0 0 rgba(250, 70, 22, 0.45)',
            'background-color': 'rgba(250, 70, 22, 0.12)',
          },
          '50%': {
            'box-shadow': '0 0 0 6px rgba(250, 70, 22, 0)',
            'background-color': 'rgba(250, 70, 22, 0.22)',
          },
        },
        'shimmer-once': {
          '0%': { transform: 'translateX(-120%)' },
          '100%': { transform: 'translateX(220%)' },
        },
        'kanban-card-in': {
          '0%': { transform: 'translateY(6px)', opacity: '0' },
          '100%': { transform: 'translateY(0)', opacity: '1' },
        },
        'count-bump': {
          '0%, 100%': { transform: 'scale(1)' },
          '40%': { transform: 'scale(1.18)' },
        },
        'review-breathe': {
          '0%, 100%': {
            'box-shadow':
              '0 0 0 2px rgba(0, 121, 191, 0.20), 0 0 14px rgba(0, 121, 191, 0.30)',
          },
          '50%': {
            'box-shadow':
              '0 0 0 4px rgba(0, 121, 191, 0.35), 0 0 22px rgba(0, 121, 191, 0.55)',
          },
        },
      },
      animation: {
        'flow-right': 'flow-right 1.8s ease-in-out infinite',
        'node-enter': 'node-enter 0.5s ease-out both',
        'cta-glow': 'cta-glow 2.2s ease-in-out infinite',
        'pipeline-pulse': 'pipeline-pulse 1.6s ease-in-out infinite',
        'shimmer-once': 'shimmer-once 1.8s ease-out 1',
        'kanban-card-in': 'kanban-card-in 0.28s ease-out both',
        'count-bump': 'count-bump 0.28s ease-out',
        'review-breathe': 'review-breathe 2.5s ease-in-out infinite',
      },
    },
  },
  plugins: [require('@tailwindcss/typography')],
};

export default config;
