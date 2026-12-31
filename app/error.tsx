'use client';

export default function GlobalErrorBoundary({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="min-h-dvh bg-alpine-topo text-slate-900 flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-6 shadow-sm text-center space-y-4">
        <h1 className="text-xl font-extrabold text-slate-900">
          Oups, une erreur est survenue
        </h1>
        <p className="text-sm text-slate-600 leading-relaxed">
          Pas d&apos;inquiétude, ta progression et tes scans hors-ligne sont conservés.
        </p>
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => reset()}
            className="w-full min-h-[48px] px-4 bg-blue-700 hover:bg-blue-800 text-white rounded-xl text-sm font-bold transition"
          >
            Réessayer
          </button>
          <button
            type="button"
            onClick={() => window.location.replace('/')}
            className="w-full min-h-[46px] px-4 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-sm font-bold transition"
          >
            Retour à l&apos;accueil
          </button>
        </div>
      </div>
    </div>
  );
}
