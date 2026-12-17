import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Aurora } from '../components/Aurora';
import { AuthProvider } from '../components/AuthModal';
import { AppShell } from '../components/AppShell';
import './globals.css';

export const metadata: Metadata = {
  title: 'Linktuno · Guest-post outreach, simplified',
  description: 'Paste your site. Find sites in your niche that publish sponsored posts. Reach them in minutes.',
};

export const viewport: Viewport = {
  themeColor: [
    { color: '#ffffff' },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://challenges.cloudflare.com" />
      </head>
      <body suppressHydrationWarning>
        <Aurora />
        <AuthProvider>
          <AppShell>{children}</AppShell>
        </AuthProvider>
      </body>
    </html>
  );
}
