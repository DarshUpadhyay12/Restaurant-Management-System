import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ivory: '#FAF6EF',
        cream: '#F4EDE1',
        champagne: '#E8DCC8',
        walnut: '#5C4033',
        espresso: '#241712',
        'antique-gold': '#B68D40',
        'gold-text': '#7A581B',
        'gold-champagne': '#D9B872',
        sage: '#2F6B4F',
        amber: '#8F5B14',
        burgundy: '#8C2D2D',
      },
      fontFamily: {
        serif: ['"Playfair Display"', 'Georgia', 'serif'],
        sans: ['"Manrope"', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        editorial: '0 8px 30px -12px rgba(36, 23, 18, 0.12)',
        'editorial-lg': '0 20px 50px -16px rgba(36, 23, 18, 0.18)',
      },
    },
  },
  plugins: [],
};

export default config;
