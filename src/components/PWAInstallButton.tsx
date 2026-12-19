import React, { useState } from 'react';
import { Download, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, isSecureContext, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  // Hide when already running as an installed standalone PWA
  if (isInstalled) {
    return null;
  }

  // Chromium / Android / Desktop native one-tap install
  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => {
          void install();
        }}
        title="Install Eave Studio app"
        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#151A25] hover:bg-[#1B2231] text-[#E6EAF2] border border-[#252D3D] hover:border-amber-500/60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
      >
        <Download className="w-3.5 h-3.5 text-amber-400" />
        <span className="hidden sm:inline">Install App</span>
      </button>
    );
  }

  // iOS Safari (supports standalone Add to Home Screen over LAN HTTP or HTTPS)
  // or non-HTTPS Docker LAN access where Android Chrome needs HTTPS / menu instructions
  if (isIOS || !isSecureContext) {
    const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
    return (
      <>
        <button
          type="button"
          onClick={() => setShowGuide(true)}
          title="Install Eave Studio on your phone"
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md bg-[#151A25] hover:bg-[#1B2231] text-[#E6EAF2] border border-[#252D3D] hover:border-amber-500/60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Smartphone className="w-3.5 h-3.5 text-amber-400" />
          <span className="hidden sm:inline">Install App</span>
        </button>

        {showGuide && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pwa-install-title"
            onClick={() => setShowGuide(false)}
          >
            <div
              className="w-full max-w-md rounded-xl bg-[#11151E] border border-[#252D3D] p-5 shadow-2xl text-[#E6EAF2]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-lg bg-[#1A202E] border border-[#2B3448] flex items-center justify-center shrink-0">
                    <Smartphone className="w-4 h-4 text-amber-400" />
                  </div>
                  <div>
                    <h3 id="pwa-install-title" className="text-sm font-semibold text-[#F8FAFC]">
                      {isIOS ? 'Install on iPhone / iPad' : 'Install on Phone (Docker LAN)'}
                    </h3>
                    <p className="text-xs text-[#94A3B8]">Add Eave Studio to your home screen</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  aria-label="Close install guide"
                  className="p-1 rounded-md text-[#94A3B8] hover:text-[#F8FAFC] hover:bg-[#1B2231] transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {isIOS ? (
                <ol className="mt-4 space-y-2.5 text-xs text-[#CBD5E1] leading-relaxed">
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-amber-500/15 text-amber-400 font-semibold flex items-center justify-center shrink-0">
                      1
                    </span>
                    <span>
                      Open this address in <strong>Safari</strong> and tap the{' '}
                      <span className="inline-flex items-center gap-1 font-semibold text-[#F8FAFC]">
                        <Share className="w-3.5 h-3.5 text-amber-400 inline" /> Share
                      </span>{' '}
                      button in the toolbar.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-amber-500/15 text-amber-400 font-semibold flex items-center justify-center shrink-0">
                      2
                    </span>
                    <span>
                      Scroll down and tap <strong>Add to Home Screen</strong>, then tap{' '}
                      <strong>Add</strong>.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-amber-500/15 text-amber-400 font-semibold flex items-center justify-center shrink-0">
                      3
                    </span>
                    <span>
                      Launch <strong>Eave Studio</strong> from your home screen for a full-screen
                      app experience.
                    </span>
                  </li>
                </ol>
              ) : (
                <div className="mt-4 space-y-3 text-xs text-[#CBD5E1] leading-relaxed">
                  <p>
                    You are currently viewing Eave Studio over plain HTTP (
                    <code className="font-mono text-[11px] text-amber-300">{currentOrigin}</code>).
                    Android Chrome requires <strong>HTTPS</strong> to enable full standalone PWA
                    installation on a LAN address.
                  </p>
                  <div className="rounded-lg bg-[#0A0C10] border border-[#1E2432] p-3 space-y-1.5">
                    <p className="font-medium text-[#F8FAFC]">Recommended for Docker:</p>
                    <p className="text-[#94A3B8]">
                      Serve this container behind an HTTPS reverse proxy (Caddy, Nginx Proxy
                      Manager, Traefik, or Tailscale HTTPS). Once opened over{' '}
                      <code className="font-mono text-[11px] text-[#E2E8F0]">https://</code>, the
                      one-tap <strong>Install App</strong> prompt appears automatically.
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#0A0C10] border border-[#1E2432] p-3 space-y-1.5">
                    <p className="font-medium text-[#F8FAFC]">Quick LAN alternative on Android:</p>
                    <p className="text-[#94A3B8]">
                      Tap Chrome&apos;s <strong>⋮ menu → Add to Home screen</strong>, or allow
                      this origin in{' '}
                      <code className="font-mono text-[11px] text-[#E2E8F0]">
                        chrome://flags/#unsafely-treat-insecure-origin-as-secure
                      </code>
                      .
                    </p>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="mt-5 w-full rounded-md bg-[#1B2231] hover:bg-[#242D40] border border-[#2C3549] py-2 text-xs font-semibold text-[#F8FAFC] transition-colors cursor-pointer"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
