---
guideId: p-rx-intake
product: pharmacy
locale: fr
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: CLINICAL_RECORD_WRITE
personas: [pharmacist, assistant]
lastVerified: origin/main@879d419
---

# Saisir une ordonnance au comptoir (papier, scan ou transfert entrant)

## 1. Objectif

- Qui: Pharmacien ou assistant autorisé à saisir les ordonnances.
- Résultat: L'ordonnance est enregistrée et attend dans la liste de vérification qu'un pharmacien la traite.

## 2. Où commencer

- Chemin: Prescriptions
- Raccourci d'ouverture: `/rx`
- Sur téléphone ou tablette: L'application est une application web tactile : ouvrez le même écran dans un navigateur de téléphone ou de tablette.

## 3. Avant de commencer

- L'ordonnance est en main ou scannée. La saisir ne délivre rien.
- N'utilisez que les dossiers de votre pharmacie. Ne saisissez pas de vraies données patient dans un compte de formation.

## 4. Étapes

1. Sélectionnez **Prescriptions**.
2. Sélectionnez **New prescription**. _(s'applique si: `perm:rx.intake`)_
3. Renseignez **Patient name**. Ou choisissez un client existant dans la liste au-dessus. Ajoutez **Patient phone** et **Known allergies** si connus. _(s'applique si: `perm:rx.intake`)_
4. Renseignez **New prescriber**. Ou choisissez un prescripteur connu. Ajoutez **Prescriber licence no.** s'il figure sur l'ordonnance. _(s'applique si: `perm:rx.intake`)_
5. Renseignez **Issue date**. Puis **Valid for (days)**, **Refills allowed** et **Priority** comme écrit sur l'ordonnance. _(s'applique si: `perm:rx.intake`)_
6. Choisissez **Scan or photo of the prescription**. Facultatif : joignez une photo ou un PDF de l'ordonnance papier. Les grandes photos sont réduites automatiquement. _(s'applique si: `perm:rx.intake`)_
7. Choisissez **Add a drug**. Cherchez par nom ou code-barres, puis réglez **Qté** et **Directions** pour chaque ligne. _(s'applique si: `perm:rx.intake`)_
8. Sélectionnez **Save prescription**. _(s'applique si: `perm:rx.intake`)_

## 5. Ce qui peut différer pour vous

- **Transfert entrant d'une autre pharmacie** (`perm:rx.intake`): Ouvrez **Transfers**, sélectionnez **Transfer in** et renseignez la pharmacie d'origine et les articles.
- **Sans autorisation de saisie** (`!perm:rx.intake`): Le bouton de nouvelle ordonnance n'apparaît pas. Vous pouvez lire la liste si votre rôle le permet.

## 6. Ce que vous devez voir en cas de réussite

La page de l'ordonnance s'ouvre sur le nouvel enregistrement avec le statut « Reçue ».

## 7. Corriger, annuler ou revenir en arrière

- Avant l'enregistrement, retirez une ligne erronée avec son bouton de suppression. Après, un pharmacien peut rejeter l'ordonnance avec un motif (voir le guide de vérification).

## 8. Problèmes courants

| Ce que vous voyez | Cause probable | Prochaine étape sûre |
|---|---|---|
| **Add at least one medicine before creating the prescription.** | Aucun médicament n'a été ajouté. | Ajoutez au moins un article. |
| **Quantity must be a whole number of 1 or more.** | La quantité n'est pas un entier d'au moins 1. | Corrigez la quantité sur la ligne et enregistrez de nouveau. |

## 9. Voir aussi, questions, version

- Guides liés: `p-rx-verify`, `p-rx-dispense`
- Dernière vérification sur: origin/main@879d419 (vérifié par rapport au code et aux ressources de langue livrés ; capture locale synthétique uniquement là où une capture est indiquée)
- Commentaires: Utilisez le lien de commentaires du panneau du guide pour signaler tout écart avec l'écran.

> Ces libellés s'affichent en anglais à l'écran (texte en attente de relecture native): "Prescriptions", "New prescription", "Patient name", "New prescriber", "Issue date", "Scan or photo of the prescription", "Add a drug", "Save prescription"

> NEEDS_NATIVE_REVIEW : étapes cliniques, financières ou de consentement ; traduction automatique, à faire relire par un locuteur natif avant publication.
