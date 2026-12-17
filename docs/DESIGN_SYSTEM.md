# Luxury Design System & Shared UI Tokens

## 1. Color Palette (WCAG AA/AAA Verified)
- **Warm Ivory (`#FAF6EF`):** Primary light canvas background.
- **Soft Cream (`#F4EDE1`):** Card, drawer, and dialog surfaces.
- **Champagne Beige (`#E8DCC8`):** Borders, table headers, subtle pills.
- **Deep Espresso (`#241712`):** Primary ink (`16.16:1` on `#FAF6EF`) and Admin Sidebar surface.
- **Walnut Brown (`#5C4033`):** Secondary body text and metadata (`8.72:1` on `#FAF6EF`).
- **Burnished Gold (`#7A581B`):** Accessible light-surface accent text & `₹` prices (`6.02:1` on `#FAF6EF`).
- **Antique Gold (`#B68D40`):** Decorative hairlines, focus rings, and non-text icons only.
- **Champagne Gold (`#D9B872`):** Highlights on Deep Espresso (`9.16:1` on `#241712`).
- **Semantic Statuses:** Sage Emerald (`#2F6B4F`), Warm Amber (`#8F5B14`), Burgundy (`#8C2D2D`).

## 2. Typography
- **Display & Headings (`font-serif`):** `Playfair Display` (500, 600, 700).
- **UI & Body (`font-sans`):** `Manrope` (400, 500, 600, 700) with `tabular-nums` for INR (`₹`) currency and tables.

## 3. Motion & 3D Guidelines
- Respect `prefers-reduced-motion` via Framer Motion `useReducedMotion()`.
- Apply 3D `perspective(1000px)` subtle card tilt only on `@media (hover: hover) and (pointer: fine)`; use pure GPU `translate3d` / `scale` on mobile devices.

## 4. Customer Dining Guidelines (Phase 4+)
- Food photography is the primary visual anchor (`4:3` editorial frames, real restaurant assets from `/uploads/menu/`).
- Common QR table selection uses a clean dropdown without PIN prompts.
- Checkout reflects **Cash Only (`PENDING` until collected by staff)** with INR itemized billing.
