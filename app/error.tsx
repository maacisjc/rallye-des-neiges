'use client';

import { useEffect } from 'react';

export default function GlobalErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[AppErrorBoundary]', error);
  }, [error]);

  return (
    <div className="min-h-dvh bg-alpine-topo text-[#0E0E0E] flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-white border-2 border-[#0E0E0E] rounded-sm overflow-hidden shadow-[4px_4px_0px_#0E0E0E] text-center">
        <div className="h-2.5 mirus-hazard" />
        <div className="p-6 space-y-4">
          <h1 className="text-xl font-black text-[#0E0E0E] tracking-tight">
            Oups, une erreur est survenue
          </h1>
          <p className="text-sm text-[#6B6A66] leading-relaxed">
            Pas d&apos;inquiétude, ta progression et tes scans hors-ligne sont conservés.
          </p>
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={() => reset()}
              className="w-full min-h-[48px] px-4 bg-[#FF3B00] hover:bg-[#D93200] text-white rounded-sm text-sm font-black uppercase tracking-wider transition"
            >
              Réessayer
            </button>
            <button
              type="button"
              onClick={() => window.location.replace('/')}
              className="w-full min-h-[46px] px-4 bg-[#0E0E0E] hover:bg-[#262626] text-white rounded-sm text-sm font-bold uppercase tracking-wider transition"
            >
              Retour à l&apos;accueil
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
