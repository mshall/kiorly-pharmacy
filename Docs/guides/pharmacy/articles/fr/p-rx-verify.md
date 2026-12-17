---
guideId: p-rx-verify
product: pharmacy
locale: fr
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: CLINICAL_PHARMACIST_ONLY
personas: [pharmacist]
lastVerified: origin/main@879d419
---

# Vérifier une ordonnance : confirmer médicament et quantité puis valider ou rejeter (pharmacien uniquement)

## 1. Objectif

- Qui: Pharmacien autorisé à valider. Caissiers et assistants ne peuvent pas faire cette étape.
- Résultat: L'ordonnance est validée et prête à délivrer, ou rejetée avec un motif enregistré.

## 2. Où commencer

- Chemin: Prescriptions › Verification
- Raccourci d'ouverture: `/rx`
- Sur téléphone ou tablette: L'application est une application web tactile : ouvrez le même écran dans un navigateur de téléphone ou de tablette.

## 3. Avant de commencer

- L'ordonnance a été saisie et figure dans la liste de vérification.
- Ce guide décrit les écrans. Le jugement professionnel et les procédures de votre pharmacie décident du résultat.

## 4. Étapes

1. Sélectionnez **Prescriptions**.
2. Sélectionnez **Verification**.
3. Sélectionnez **Ouvrir**. Sur la ligne de l'ordonnance. _(s'applique si: `perm:rx.validate`)_
4. Vérifiez **Known allergies**. Lisez les allergies et la liste de problèmes affichées sur la page.
5. Sélectionnez **Identify the medicine**. Seulement sur les lignes affichant **Needs a pharmacist to identify the medicine** : choisissez le médicament réel. _(s'applique si: `perm:rx.validate AND state:line=NEEDS_ID`)_
6. Sélectionnez **Confirm quantity**. _(s'applique si: `perm:rx.validate`)_
7. Sélectionnez **Validate prescription**. _(s'applique si: `perm:rx.validate AND state:rx=RECEIVED_OR_VALIDATING`)_
8. Sélectionnez **Reject prescription**. Alternative à la validation : saisissez **Motif** et confirmez. _(s'applique si: `perm:rx.validate AND state:rx=RECEIVED_OR_VALIDATING`)_

## 5. Ce qui peut différer pour vous

- **Pas pharmacien** (`!perm:rx.validate`): Les boutons valider et rejeter n'apparaissent pas. Demandez au pharmacien de garde.
- **À corriger** (`state:rx=VALIDATING`): Le statut **Needs fixes** signifie que des problèmes doivent être corrigés avant validation.

## 6. Ce que vous devez voir en cas de réussite

Le badge devient « Validée » (ou « Rejetée »). Une ordonnance validée affiche la section de délivrance.

## 7. Corriger, annuler ou revenir en arrière

- La validation n'a pas de bouton d'annulation sur cet écran. Une ordonnance rejetée reste au dossier avec son motif. Si une ordonnance validée ne doit pas être délivrée, ne lancez pas la délivrance ; utilisez l'annulation du guide de délivrance si elle a commencé.

## 8. Problèmes courants

| Ce que vous voyez | Cause probable | Prochaine étape sûre |
|---|---|---|
| Le rejet exige un motif | Le motif est obligatoire (3 caractères minimum). | Écrivez un motif court et clair puis confirmez. |

## 9. Voir aussi, questions, version

- Guides liés: `p-rx-intake`, `p-rx-dispense`
- Dernière vérification sur: origin/main@879d419 (vérifié par rapport au code et aux ressources de langue livrés ; capture locale synthétique uniquement là où une capture est indiquée)
- Commentaires: Utilisez le lien de commentaires du panneau du guide pour signaler tout écart avec l'écran.

> Ces libellés s'affichent en anglais à l'écran (texte en attente de relecture native): "Prescriptions", "Verification", "Known allergies", "Identify the medicine", "Confirm quantity", "Validate prescription", "Reject prescription"

> NEEDS_NATIVE_REVIEW : étapes cliniques, financières ou de consentement ; traduction automatique, à faire relire par un locuteur natif avant publication.
