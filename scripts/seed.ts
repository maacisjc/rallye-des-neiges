import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createClient } from '@supabase/supabase-js';

// Charger .env.local automatiquement avec Node 22+/24+
const envPath = resolve(process.cwd(), '.env.local');
if (existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

const args = process.argv.slice(2);
const isDryRun = args.includes('--dry-run');
const shouldReset = args.includes('--reset');
const showHelp = args.includes('--help') || args.includes('-h');
const urlArg = args.find((a) => a.startsWith('--url='));
const BASE_URL = (
  urlArg?.slice('--url='.length) ||
  process.env.NEXT_PUBLIC_SITE_URL ||
  'https://rallye-des-neiges.vercel.app'
).replace(/\/$/, '');

if (showHelp) {
  console.log(`
Usage: node scripts/seed.ts [options]

Options:
  --url=https://mon-domaine.fr   URL de base pour les liens NFC/QR (défaut: NEXT_PUBLIC_SITE_URL)
  --dry-run                      Simule la génération sans écrire en base Supabase
  --reset                        Supprime les équipes existantes avant d'insérer les 20 nouvelles
  -h, --help                     Affiche cette aide
`);
  process.exit(0);
}

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
  console.error('❌ Variables manquantes : NEXT_PUBLIC_SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY dans .env.local');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

const TEAM_NAMES = [
  'Les Bronzés',
  'Chamois Turbo',
  'Yétis du CSE',
  'Tout Schuss',
  'Poudreuse Express',
  'Les Marmottes',
  'Carving Club',
  'Avalanche Team',
  'Génépi Squad',
  'San Sicario Stars',
  'Les Flocons',
  'Vin Chaud Crew',
  'Raclette Force',
  'Dahus Alpins',
  'Via Lattea Riders',
  'Télésiège VIP',
  'Piste Noire',
  'Les Pingouins',
  'Bâtons Cassés',
  'Chasseurs de Fût',
];

function shuffleArray<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function generatePin(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function escapeCsv(value: string | number | boolean): string {
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

type CheckpointRow = {
  id: string;
  name: string;
  secret_token: string;
  backup_code: string | null;
  points: number;
  is_final: boolean;
};

async function main() {
  console.log(`🏔️  Rallye des Neiges — Seed & Export (${isDryRun ? 'DRY RUN' : 'PRODUCTION'})`);
  console.log(`🌐 Base URL NFC/QR : ${BASE_URL}\n`);

  const { data: checkpoints, error: cpError } = await supabase
    .from('checkpoints')
    .select('id, name, secret_token, backup_code, points, is_final')
    .order('is_final', { ascending: true })
    .order('name');

  if (cpError) {
    console.error('❌ Erreur lecture checkpoints :', cpError.message);
    process.exit(1);
  }

  const allCheckpoints = (checkpoints || []) as CheckpointRow[];
  const regularIds = allCheckpoints.filter((cp) => !cp.is_final).map((cp) => cp.id);

  if (allCheckpoints.length === 0) {
    console.warn('⚠️  Aucun checkpoint trouvé en base. Crée d’abord tes balises dans Supabase.');
  } else {
    console.log(`✅ ${allCheckpoints.length} balise(s) trouvée(s) (${regularIds.length} régulières).`);
  }

  // Génération des 20 équipes
  const generatedTeams = TEAM_NAMES.map((name) => ({
    name,
    pin_code: generatePin(),
    score: 0,
    assigned_order: shuffleArray(regularIds),
  }));

  if (!isDryRun) {
    const { count } = await supabase
      .from('teams')
      .select('id', { count: 'exact', head: true });

    if ((count ?? 0) > 0 && !shouldReset) {
      console.log(
        `ℹ️  ${count} équipe(s) déjà présente(s) en base. Insertion ignorée (ajoute --reset pour réinitialiser).`
      );
    } else {
      if (shouldReset && (count ?? 0) > 0) {
        const { error: delErr } = await supabase
          .from('teams')
          .delete()
          .neq('id', '00000000-0000-0000-0000-000000000000');
        if (delErr) {
          console.error('❌ Erreur suppression équipes :', delErr.message);
          process.exit(1);
        }
        console.log('🗑️  Anciennes équipes supprimées.');
      }

      const { error: insertErr } = await supabase.from('teams').insert(generatedTeams);
      if (insertErr) {
        console.error('❌ Erreur insertion équipes :', insertErr.message);
        process.exit(1);
      }
      console.log(`✅ ${generatedTeams.length} équipes créées dans Supabase !`);
    }
  } else {
    console.log(`🧪 [DRY RUN] ${generatedTeams.length} équipes générées en mémoire.`);
  }

  // Export CSV dans scripts/output/
  const outputDir = resolve(process.cwd(), 'scripts', 'output');
  mkdirSync(outputDir, { recursive: true });

  const teamsCsvLines = [
    'team_name,pin_code,checkpoints_count',
    ...generatedTeams.map((t) =>
      [escapeCsv(t.name), escapeCsv(t.pin_code), t.assigned_order.length].join(',')
    ),
  ];
  const teamsCsvPath = resolve(outputDir, 'teams-pins.csv');
  writeFileSync(teamsCsvPath, teamsCsvLines.join('\n'), 'utf8');

  const urlsCsvLines = [
    'checkpoint_name,is_final,backup_code,points,nfc_qr_url',
    ...allCheckpoints.map((cp) => {
      const scanUrl = `${BASE_URL}/scan?c=${encodeURIComponent(cp.id)}&t=${encodeURIComponent(cp.secret_token)}`;
      return [
        escapeCsv(cp.name),
        cp.is_final ? 'true' : 'false',
        escapeCsv(cp.backup_code || ''),
        cp.points,
        escapeCsv(scanUrl),
      ].join(',');
    }),
  ];
  const urlsCsvPath = resolve(outputDir, 'nfc-qr-urls.csv');
  writeFileSync(urlsCsvPath, urlsCsvLines.join('\n'), 'utf8');

  console.log(`\n📄 Fichiers exportés :`);
  console.log(`   - ${teamsCsvPath}`);
  console.log(`   - ${urlsCsvPath}`);

  if (allCheckpoints.length > 0) {
    console.log('\n🔗 Aperçu des URLs NFC NTAG215 / QR :');
    for (const cp of allCheckpoints.slice(0, 5)) {
      console.log(`   [${cp.name}] ${BASE_URL}/scan?c=${cp.id}&t=${cp.secret_token}`);
    }
    if (allCheckpoints.length > 5) {
      console.log(`   ... et ${allCheckpoints.length - 5} autre(s) dans nfc-qr-urls.csv`);
    }
  }
}

main().catch((err) => {
  console.error('❌ Erreur inattendue :', err);
  process.exit(1);
});
