import { Suspense } from 'react';
import AdminTeamDetailClient from '@/components/AdminTeamDetailClient';

export default function AdminTeamDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div className="min-h-dvh bg-slate-950 text-white flex items-center justify-center">
          Chargement de la fiche équipe...
        </div>
      }
    >
      <AdminTeamDetailClient params={params} />
    </Suspense>
  );
}
