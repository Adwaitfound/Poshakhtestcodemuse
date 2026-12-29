import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-manrope)', "-apple-system", "BlinkMacSystemFont", "Segoe UI", "sans-serif"],
      },
      colors: {
        "emerald-pine": "#084734",
        "lime-glow": "#CEF17B",
        "green-tea": "#CDEDB3",
      },
    },
  },
  plugins: [],
};
export default config;
