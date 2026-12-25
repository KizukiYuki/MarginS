/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        surface: {
          app: "rgb(var(--surface-app) / <alpha-value>)",
          panel: "rgb(var(--surface-panel) / <alpha-value>)",
          raised: "rgb(var(--surface-raised) / <alpha-value>)",
          control: "rgb(var(--surface-control) / <alpha-value>)",
          hover: "rgb(var(--surface-hover) / <alpha-value>)",
          inset: "rgb(var(--surface-inset) / <alpha-value>)"
        },
        line: {
          DEFAULT: "rgb(var(--line) / <alpha-value>)",
          strong: "rgb(var(--line-strong) / <alpha-value>)"
        },
        content: {
          strong: "rgb(var(--content-strong) / <alpha-value>)",
          primary: "rgb(var(--content-primary) / <alpha-value>)",
          secondary: "rgb(var(--content-secondary) / <alpha-value>)",
          muted: "rgb(var(--content-muted) / <alpha-value>)",
          faint: "rgb(var(--content-faint) / <alpha-value>)"
        },
        accent: {
          DEFAULT: "rgb(var(--accent) / <alpha-value>)",
          hover: "rgb(var(--accent-hover) / <alpha-value>)",
          muted: "rgb(var(--accent-muted) / <alpha-value>)"
        },
        "accent-text": "rgb(var(--accent-text) / <alpha-value>)",
        "on-accent": "rgb(var(--on-accent) / <alpha-value>)",
        "on-warning": "rgb(var(--on-warning) / <alpha-value>)",
        danger: {
          DEFAULT: "rgb(var(--danger) / <alpha-value>)",
          soft: "rgb(var(--danger-soft) / <alpha-value>)",
          border: "rgb(var(--danger-border) / <alpha-value>)"
        },
        warning: {
          DEFAULT: "rgb(var(--warning) / <alpha-value>)",
          soft: "rgb(var(--warning-soft) / <alpha-value>)",
          border: "rgb(var(--warning-border) / <alpha-value>)",
          solid: "rgb(var(--warning-solid) / <alpha-value>)"
        },
        success: {
          DEFAULT: "rgb(var(--success) / <alpha-value>)",
          soft: "rgb(var(--success-soft) / <alpha-value>)",
          border: "rgb(var(--success-border) / <alpha-value>)"
        },
        info: {
          DEFAULT: "rgb(var(--info) / <alpha-value>)",
          soft: "rgb(var(--info-soft) / <alpha-value>)",
          border: "rgb(var(--info-border) / <alpha-value>)"
        }
      },
      fontSize: {
        "ui-micro": ["calc(11px * var(--ui-font-scale, 1))", { lineHeight: "1.4", letterSpacing: "0.04em" }],
        "ui-caption": ["calc(12px * var(--ui-font-scale, 1))", { lineHeight: "1.5" }],
        "ui-small": ["calc(13px * var(--ui-font-scale, 1))", { lineHeight: "1.55" }],
        "ui-body": ["calc(14px * var(--ui-font-scale, 1))", { lineHeight: "1.65" }],
        "ui-label": ["calc(15px * var(--ui-font-scale, 1))", { lineHeight: "1.45" }],
        "ui-title": ["calc(18px * var(--ui-font-scale, 1))", { lineHeight: "1.35" }],
        "ui-splash": ["calc(32px * var(--ui-font-scale, 1))", { lineHeight: "1.2" }],
        "ui-display": ["calc(38px * var(--ui-font-scale, 1))", { lineHeight: "1.2", letterSpacing: "-0.02em" }]
      },
      fontFamily: {
        sans: ["'Inter'", "-apple-system", "'Segoe UI'", "'Microsoft YaHei UI'", "'Microsoft YaHei'", "sans-serif"],
        serif: ["'Libre Baskerville'", "Georgia", "'Times New Roman'", "'Songti SC'", "'SimSun'", "serif"],
        mono: ["'Source Code Pro'", "'Fira Code'", "'Cascadia Code'", "Consolas", "monospace"]
      },
      boxShadow: {
        panel: "none",
        float: "none"
      },
      keyframes: {
        "fade-in": {
          from: { opacity: "0" },
          to: { opacity: "1" }
        },
        shimmer: {
          "0%": { backgroundPosition: "-400px 0" },
          "100%": { backgroundPosition: "400px 0" }
        }
      },
      animation: {
        "fade-in": "fade-in 160ms ease-out",
        shimmer: "shimmer 1.4s linear infinite"
      }
    }
  },
  plugins: []
};
