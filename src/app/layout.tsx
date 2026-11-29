import type { Metadata } from 'next';
import localFont from 'next/font/local';
import { headers } from 'next/headers';
import './globals.css';

// Self-hosted (not next/font/google) — the Google loader fetches font
// metadata from Google's servers at build time, which failed intermittently
// on Vercel's build machine (TypeError in next/font's google loader.js) even
// though nothing about the font itself changed. Self-hosting removes that
// external network dependency from the build entirely. Files are the same
// Archivo weights (400/600/800, latin subset) Google Fonts was serving.
const archivo = localFont({
  src: [
    { path: '../fonts/archivo-400.woff', weight: '400', style: 'normal' },
    { path: '../fonts/archivo-600.woff', weight: '600', style: 'normal' },
    { path: '../fonts/archivo-800.woff', weight: '800', style: 'normal' },
  ],
  variable: '--font-archivo',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'LinkVision Certificate',
  description: 'QR-Verified Training Certificate Generation Platform — LinkVision Software Solution Ltd.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // Reading headers() here — even without using the value — is what tells
  // Next.js to switch this render into per-request nonce mode and stamp the
  // CSP nonce (generated in middleware.ts) onto the <script> tags IT emits
  // (webpack runtime, page chunks, hydration data). Without this line, none
  // of Next's own scripts carry the nonce, so the production CSP's
  // 'strict-dynamic' (which disables host-based allowlisting) blocks every
  // script on the page — this broke the entire app, not just one page. See
  // SECURITY.md.
  headers();

  return (
    <html lang="en" className={archivo.variable}>
      <body className="antialiased">{children}</body>
    </html>
  );
}
