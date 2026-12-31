'use client';

import {
  AlertTriangleIcon,
  ClockIcon,
  CompassIcon,
  FlagIcon,
  QrCodeIcon,
  TicketIcon,
  TrophyIcon,
  WifiOffIcon,
} from '@/components/Icons';
import { formatTimeShortFR } from '@/lib/san-sicario';

interface GameRulesProps {
  plannedEndTime?: string | null;
  gpsPenaltyMinutes?: number;
  compact?: boolean;
}

export default function GameRules({
  plannedEndTime = null,
  gpsPenaltyMinutes = 10,
  compact = false,
}: GameRulesProps) {
  const endTimeLabel = plannedEndTime ? formatTimeShortFR(plannedEndTime) : null;
  const pad = compact ? 'p-3' : 'p-3.5';

  return (
    <div className="space-y-2.5 text-sm text-slate-700 leading-relaxed">
      <div className={`flex items-start gap-3 bg-slate-50 border border-slate-200/80 rounded-xl ${pad}`}>
        <CompassIcon size={18} className="text-blue-700 shrink-0 mt-0.5" />
        <p>
          <strong className="text-slate-900">Format course à ski :</strong> la position précise de ta
          balise cible est affichée sur la carte. Rejoins tes balises dans l&apos;ordre indiqué et
          scanne la puce NFC ou le QR Code sur place.
        </p>
      </div>

      <div className={`flex items-start gap-3 bg-slate-50 border border-slate-200/80 rounded-xl ${pad}`}>
        <TicketIcon size={18} className="text-orange-600 shrink-0 mt-0.5" />
        <p>
          <strong className="text-slate-900">Indices &amp; Chasse au Fût :</strong> chaque balise
          débloque un indice (d&apos;abord des <em>Détails</em> visuels, puis la <em>Zone</em>). Les
          indices servent uniquement à trouver le Fût — la balise <strong>Arrivée</strong> n&apos;est
          jamais affichée sur la carte.
        </p>
      </div>

      <div className={`flex items-start gap-3 bg-emerald-50/80 border border-emerald-200 rounded-xl ${pad}`}>
        <FlagIcon size={18} className="text-emerald-700 shrink-0 mt-0.5" />
        <p className="text-emerald-950">
          <strong className="text-emerald-900">Arrivée anticipée autorisée :</strong> dès que vous
          trouvez le Fût, scannez la balise <strong>Arrivée</strong> même si vous n&apos;avez pas
          validé toutes les balises du parcours. Ce scan arrête immédiatement votre chrono !
        </p>
      </div>

      <div className={`flex items-start gap-3 bg-slate-50 border border-slate-200/80 rounded-xl ${pad}`}>
        <TrophyIcon size={18} className="text-amber-600 shrink-0 mt-0.5" />
        <p>
          <strong className="text-slate-900">Classement :</strong> d&apos;abord les équipes ayant
          validé l&apos;Arrivée (au meilleur temps net depuis le top départ, pénalités incluses), puis
          les autres au nombre de balises validées et à l&apos;heure du dernier scan.
        </p>
      </div>

      <div className={`flex items-start gap-3 bg-slate-50 border border-slate-200/80 rounded-xl ${pad}`}>
        <AlertTriangleIcon size={18} className="text-amber-600 shrink-0 mt-0.5" />
        <p>
          <strong className="text-slate-900">Fair-play &amp; pénalités :</strong> équipe groupée sur
          les pistes (hors-piste interdit), ne pas déplacer ni masquer les balises. Une alerte GPS
          confirmée par l&apos;organisation ajoute{' '}
          <strong className="tabular-nums">+{gpsPenaltyMinutes} min</strong> au chrono (aucune
          pénalité si l&apos;orga valide manuellement une balise abîmée).
        </p>
      </div>

      {endTimeLabel && endTimeLabel !== '—' && (
        <div className={`flex items-start gap-3 bg-amber-50 border border-amber-200 rounded-xl ${pad}`}>
          <ClockIcon size={18} className="text-amber-700 shrink-0 mt-0.5" />
          <p className="text-amber-950">
            <strong className="text-amber-900">Heure limite :</strong> fin du rallye prévue à{' '}
            <strong className="tabular-nums">{endTimeLabel}</strong> (avant la fermeture des pistes).
            Rejoignez le point d&apos;arrivée à l&apos;heure.
          </p>
        </div>
      )}

      <div className={`flex items-start gap-3 bg-slate-50 border border-slate-200/80 rounded-xl ${pad}`}>
        <WifiOffIcon size={18} className="text-slate-600 shrink-0 mt-0.5" />
        <p>
          <strong className="text-slate-900">Mode hors-ligne :</strong> si la 4G coupe en altitude,
          ton scan QR/NFC est enregistré sur ton téléphone et synchronisé automatiquement au retour
          du réseau.
        </p>
      </div>

      <div className={`flex items-start gap-3 bg-blue-50 border border-blue-200 rounded-xl ${pad} text-xs text-blue-900`}>
        <QrCodeIcon size={16} className="text-blue-700 shrink-0 mt-0.5" />
        <p>
          <strong>Contact organisation :</strong> Emeric{' '}
          <a
            href="tel:+32477079852"
            onClick={(event) => {
              if (!window.confirm('Appeler Emeric au 0477 07 98 52 ?')) {
                event.preventDefault();
              }
            }}
            className="underline underline-offset-2 font-semibold hover:text-blue-950"
          >
            0477 07 98 52
          </a>
          {' — '}Sam{' '}
          <a
            href="tel:+32487489796"
            onClick={(event) => {
              if (!window.confirm('Appeler Sam au 0487 48 97 96 ?')) {
                event.preventDefault();
              }
            }}
            className="underline underline-offset-2 font-semibold hover:text-blue-950"
          >
            0487 48 97 96
          </a>
          . Amusez-vous et restez prudents sur les pistes !
        </p>
      </div>
    </div>
  );
}
