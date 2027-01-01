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
    <div className="space-y-2.5 text-sm text-[#0E0E0E]/85 leading-relaxed">
      <div className={`flex items-start gap-3 bg-[#F6F5F2] border border-[#0E0E0E]/15 rounded-sm ${pad}`}>
        <CompassIcon size={18} className="text-[#C42900] shrink-0 mt-0.5" />
        <p>
          <strong className="text-[#0E0E0E]">Format course à ski :</strong> la position précise de ta
          balise cible est affichée sur la carte. Rejoins tes balises dans l&apos;ordre indiqué et
          scanne la puce NFC ou le QR Code sur place.
        </p>
      </div>

      <div className={`flex items-start gap-3 bg-[#F6F5F2] border border-[#0E0E0E]/15 rounded-sm ${pad}`}>
        <TicketIcon size={18} className="text-[#C42900] shrink-0 mt-0.5" />
        <p>
          <strong className="text-[#0E0E0E]">Indices &amp; Chasse au Fût :</strong> chaque balise
          débloque un indice (d&apos;abord des <em>Détails</em> visuels, puis la <em>Zone</em>). Les
          indices servent uniquement à trouver le Fût — la balise <strong>Arrivée</strong> n&apos;est
          jamais affichée sur la carte.
        </p>
      </div>

      <div className={`flex items-start gap-3 bg-[#FFF1EC] border-2 border-[#C42900] rounded-sm ${pad}`}>
        <FlagIcon size={18} className="text-[#C42900] shrink-0 mt-0.5" />
        <p className="text-[#0E0E0E]">
          <strong>Arrivée anticipée autorisée :</strong> dès que vous trouvez le Fût, scannez la
          balise <strong>Arrivée</strong> même si vous n&apos;avez pas validé toutes les balises du
          parcours. Ce scan arrête immédiatement votre chrono !
        </p>
      </div>

      <div className={`flex items-start gap-3 bg-[#F6F5F2] border border-[#0E0E0E]/15 rounded-sm ${pad}`}>
        <TrophyIcon size={18} className="text-[#0E0E0E] shrink-0 mt-0.5" />
        <p>
          <strong className="text-[#0E0E0E]">Classement :</strong> d&apos;abord les équipes ayant
          validé l&apos;Arrivée (au meilleur temps net depuis le top départ, pénalités incluses), puis
          les autres au nombre de balises validées et à l&apos;heure du dernier scan.
        </p>
      </div>

      <div className={`flex items-start gap-3 bg-[#F6F5F2] border border-[#0E0E0E]/15 rounded-sm ${pad}`}>
        <AlertTriangleIcon size={18} className="text-[#C42900] shrink-0 mt-0.5" />
        <p>
          <strong className="text-[#0E0E0E]">Fair-play &amp; pénalités :</strong> équipe groupée sur
          les pistes (hors-piste interdit), ne pas déplacer ni masquer les balises. Une alerte GPS
          confirmée par l&apos;organisation ajoute{' '}
          <strong className="tabular-nums text-[#0E0E0E]">+{gpsPenaltyMinutes} min</strong> au chrono
          (aucune pénalité si l&apos;orga valide manuellement une balise abîmée).
        </p>
      </div>

      {endTimeLabel && endTimeLabel !== '—' && (
        <div className={`flex items-start gap-3 bg-[#FFF1EC] border border-[#C42900]/50 rounded-sm ${pad}`}>
          <ClockIcon size={18} className="text-[#C42900] shrink-0 mt-0.5" />
          <p className="text-[#0E0E0E]">
            <strong>Heure limite :</strong> fin du rallye prévue à{' '}
            <strong className="tabular-nums">{endTimeLabel}</strong> (avant la fermeture des pistes).
            Rejoignez le point d&apos;arrivée à l&apos;heure.
          </p>
        </div>
      )}

      <div className={`flex items-start gap-3 bg-[#F6F5F2] border border-[#0E0E0E]/15 rounded-sm ${pad}`}>
        <WifiOffIcon size={18} className="text-[#0E0E0E] shrink-0 mt-0.5" />
        <p>
          <strong className="text-[#0E0E0E]">Mode hors-ligne :</strong> si la 4G coupe en altitude,
          ton scan QR/NFC est enregistré sur ton téléphone (ta carte et tes indices déjà débloqués
          restent visibles en cache). La balise suivante et son indice se débloqueront dès le retour
          du réseau.
        </p>
      </div>

      <div className={`flex items-start gap-3 bg-[#0E0E0E] text-white rounded-sm ${pad} text-xs`}>
        <QrCodeIcon size={16} className="text-[#FF7A52] shrink-0 mt-0.5" />
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <strong className="text-[#FF7A52]">Secours &amp; Urgence pistes (Italie) :</strong>
            <a
              href="tel:112"
              className="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-sm bg-[#C42900] hover:bg-[#A62200] text-white font-black tracking-wide transition"
            >
              Appeler le 112
            </a>
          </div>
          <p>
            <strong className="text-[#FF7A52]">Contact organisation :</strong> Emeric{' '}
            <a
              href="tel:+32477079852"
              className="inline-flex items-center min-h-[36px] underline underline-offset-2 font-bold text-white hover:text-[#FF7A52]"
            >
              0477 07 98 52
            </a>
            {' — '}Sam{' '}
            <a
              href="tel:+32487489796"
              className="inline-flex items-center min-h-[36px] underline underline-offset-2 font-bold text-white hover:text-[#FF7A52]"
            >
              0487 48 97 96
            </a>
            . Amusez-vous et restez prudents sur les pistes !
          </p>
        </div>
      </div>
    </div>
  );
}
