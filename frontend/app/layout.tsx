import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Aurora } from '../components/Aurora';
import { AuthProvider } from '../components/AuthModal';
import { Footer } from '../components/Footer';
import { Nav } from '../components/Nav';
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
      <body suppressHydrationWarning>
        <Aurora />
        <AuthProvider>
          <Nav />
          <main className="page">{children}</main>
          <Footer />
        </AuthProvider>
      </body>
    </html>
  );
}
