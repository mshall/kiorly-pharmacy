---
guideId: p-bank-reconciliation
product: pharmacy
locale: fr
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: FINANCIAL
personas: [manager, owner]
lastVerified: origin/main@879d419
---

# Rapprocher un relevé bancaire avec les paiements carte, InstaPay, Fawry et portefeuille

## 1. Objectif

- Qui: Responsable ou propriétaire autorisé au rapprochement ; une deuxième personne autorisée le clôture.
- Résultat: Chaque ligne bancaire est rapprochée d'un paiement enregistré ou ignorée avec motif, puis le relevé est clôturé par deux personnes.

## 2. Où commencer

- Chemin: Rapprochement bancaire
- Raccourci d'ouverture: `/reconciliation`
- Sur téléphone ou tablette: L'application est une application web tactile : ouvrez le même écran dans un navigateur de téléphone ou de tablette.

## 3. Avant de commencer

- Exportez le relevé de votre banque en CSV avec date, montant, référence et description. Les entrées sont positives. Un même fichier importé deux fois est détecté.

## 4. Étapes

1. Sélectionnez **Rapprochement bancaire**.
2. Choisissez **Fichier du relevé (CSV)**. _(s'applique si: `perm:finance.reconcile`)_
3. Sélectionnez **Importer**. _(s'applique si: `perm:finance.reconcile`)_
4. Sélectionnez **Ouvert**. Ouvrez le relevé importé dans la liste. _(s'applique si: `perm:finance.reconcile`)_
5. Sélectionnez **Rapprocher automatiquement**. _(s'applique si: `perm:finance.reconcile`)_
6. Sélectionnez **Rapprocher**. Pour une ligne restée ouverte : choisissez le paiement du même montant. Ou **Ignorer** avec un motif tel que des frais bancaires. _(s'applique si: `perm:finance.reconcile`)_
7. Sélectionnez **Préparer la clôture**. _(s'applique si: `perm:finance.reconcile`)_
8. Sélectionnez **Approuver la clôture**. Faite par une autre personne que celle qui a préparé. _(s'applique si: `perm:finance.reconcile.approve`)_

## 5. Ce qui peut différer pour vous

- **Même personne** (`perm:finance.reconcile.approve`): **Vous avez préparé cette clôture : c’est donc quelqu’un d’autre qui l’approuve.**

## 6. Ce que vous devez voir en cas de réussite

Le statut passe d'ouvert à en attente d'approbation puis clôturé, avec la date et le montant rapproché.

## 7. Corriger, annuler ou revenir en arrière

- Un rapprochement ou une mise à l'écart erroné peut être annulé sur la ligne tant que le relevé est ouvert ou préparé ; **Rouvrir** rouvre un relevé pour correction.

## 8. Problèmes courants

| Ce que vous voyez | Cause probable | Prochaine étape sûre |
|---|---|---|
| **Aucun paiement non rapproché de ce site n’a ce montant.** | Aucun paiement non rapproché de ce montant dans cette succursale. | Vérifiez montant et succursale, ou ignorez la ligne avec un motif. |

## 9. Voir aussi, questions, version

- Guides liés: `p-shift-close`, `p-stock-count`
- Dernière vérification sur: origin/main@879d419 (vérifié par rapport au code et aux ressources de langue livrés ; capture locale synthétique uniquement là où une capture est indiquée)
- Commentaires: Utilisez le lien de commentaires du panneau du guide pour signaler tout écart avec l'écran.

> NEEDS_NATIVE_REVIEW : étapes cliniques, financières ou de consentement ; traduction automatique, à faire relire par un locuteur natif avant publication.
