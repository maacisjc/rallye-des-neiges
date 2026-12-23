# Checklist Terrain — Rallye des Neiges (San Sicario)

Checklist pratique à dérouler la veille au soir puis le matin même sur les pistes avant de lancer les équipes.

---

## 1. La veille au soir (Préparation & Configuration)

- [ ] **Base de données & Vercel**
  - [ ] Exécuter la dernière version de `supabase/schema.sql` dans **Supabase → SQL Editor** (active le RLS strict, `game_state.status` et les RPC atomiques).
  - [ ] Vérifier que `ADMIN_PASSWORD` (sans `NEXT_PUBLIC_`) est bien configuré dans **Vercel → Settings → Environment Variables** avec un vrai mot de passe.
  - [ ] Vérifier qu'aucun `NEXT_PUBLIC_ADMIN_PASSWORD` ni `NEXT_PUBLIC_ADMIN_PIN` ne traîne dans Vercel.
- [ ] **Nettoyage**
  - [ ] Supprimer les équipes de test (`Test-n1`, équipe témoin, etc.) depuis `/admin`.
  - [ ] Passer le statut global du jeu sur **`En attente`**.
- [ ] **Balises NFC & QR codes**
  - [ ] Vérifier que chaque tag NFC contient la bonne URL : `/scan?token=<UUID>`.
  - [ ] Cliquer sur **`Imprimer tous les QR codes (A4)`** dans `/admin` et imprimer la planche de secours.
  - [ ] Plastifier chaque QR code (avec du ruban adhésif résistant au froid / colliers Rilsan).
  - [ ] **Test croisé iOS / Android :** scanner chaque tag NFC avec un iPhone (vérifier l'ouverture directe dans Safari) et avec un Android.
- [ ] **Indices & Parcours**
  - [ ] Vérifier l'ordre global des indices (`1..N`) dans le Bloc 2 de `/admin`.
  - [ ] Une fois toutes les équipes inscrites, cliquer sur **`Générer liste unique pour chaque équipe`** *(ne pas relancer après le départ !)*.

---

## 2. Pose sur le terrain (Matin du rallye)

- [ ] **Calibrage GPS**
  - [ ] Devant chaque balise, ouvrir `/admin`, déplier la balise et appuyer sur **`Calibrer ici`**.
  - [ ] Vérifier que le badge orange `Hors zone` disparaît.
- [ ] **Protection physique**
  - [ ] Fixer les tags NFC et QR codes hors de portée des dameurs et de la neige fraîche (sous un panneau, côté abrité du vent).
  - [ ] Prendre une photo de repère de chaque emplacement pour pouvoir guider une équipe si besoin.
- [ ] **Couverture 4G**
  - [ ] Tester le signal 4G sur chaque emplacement.
  - [ ] Noter les balises situées en zone blanche (la file d'attente hors-ligne `localStorage` resynchronisera le scan dès le retour au réseau).

---

## 3. Test à blanc avec une équipe témoin (15 min avant le départ)

- [ ] **Test de blocage avant départ**
  - [ ] Laisser le statut sur **`En attente`**.
  - [ ] Vérifier qu'un scan affiche bien le refus (*« Le rallye n'a pas encore commencé »*) et ne se met pas en file hors-ligne.
- [ ] **Test de parcours complet (en 4G, pas en Wi-Fi)**
  - [ ] Passer le statut sur **`En cours`**.
  - [ ] Tester l'inscription / connexion d'une équipe témoin sur téléphone.
  - [ ] Scanner une mauvaise balise (`M+2`) → doit être refusé (`403`).
  - [ ] Scanner la bonne balise → vibration, confettis, indice débloqué.
  - [ ] Vérifier la mise à jour automatique sur le téléphone d'un coéquipier (~15–18 s).
  - [ ] Tester le bouton **`Valider l'étape`** depuis `/admin` et vérifier l'historique sur la fiche `/admin/teams/[id]`.
- [ ] **Nettoyage final**
  - [ ] Supprimer l'équipe témoin depuis `/admin`.
  - [ ] Vérifier que le statut global est bien sur **`En cours`** avant de donner le top départ.

---

## 4. Kit de secours sur toi pendant le jeu

- [ ] Téléphone chargé à 100 % + **batterie externe** (gardés dans une poche intérieure au chaud).
- [ ] 2–3 QR codes de rechange + colliers Rilsan / scotch épais si un tag est arraché.
- [ ] Session `/admin` déjà ouverte et connectée dans le navigateur de ton téléphone (pour valider une étape à distance en 1 clic si une équipe t'envoie une photo d'une balise enneigée ou abîmée).