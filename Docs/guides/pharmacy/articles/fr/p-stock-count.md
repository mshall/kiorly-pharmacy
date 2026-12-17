---
guideId: p-stock-count
product: pharmacy
locale: fr
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: OPERATIONAL_FINANCIAL
personas: [assistant, pharmacist, manager]
lastVerified: origin/main@879d419
---

# Faire l'inventaire et approuver les écarts

## 1. Objectif

- Qui: Qui a l'autorisation d'inventaire compte ; qui a l'autorisation d'approbation approuve ou rejette.
- Résultat: Les quantités comptées sont comparées aux attendues ; après approbation, le stock est aligné et chaque écart est un mouvement enregistré.

## 2. Où commencer

- Chemin: Stock › Inventaires
- Raccourci d'ouverture: `/inventory`
- Sur téléphone ou tablette: L'application est une application web tactile : ouvrez le même écran dans un navigateur de téléphone ou de tablette.

## 3. Avant de commencer

- Comptez chaque lot avant de soumettre : l'écran indique combien restent à compter.
- Si possible, suspendez la vente des articles comptés pour que les quantités ne bougent pas.

## 4. Étapes

1. Sélectionnez **Stock**.
2. Sélectionnez **Inventaires**. _(s'applique si: `perm:inventory.count`)_
3. Sélectionnez **Lancer un inventaire complet**. _(s'applique si: `perm:inventory.count`)_
4. Renseignez **Compté**. Saisissez la quantité comptée pour chaque lot (entier ≥ 0). La progression s'affiche : **{{done}} lots comptés sur {{total}}**. _(s'applique si: `perm:inventory.count`)_
5. Sélectionnez **Soumettre pour approbation**. _(s'applique si: `perm:inventory.count`)_
6. Sélectionnez **Approuver les écarts**. Examinez **Écart** par lot puis confirmez **Approuver et enregistrer**. Un écart sur contrôlé exige un témoin. _(s'applique si: `perm:inventory.count.approve`)_
7. Sélectionnez **Rejeter l’inventaire**. Alternative : clôturer l'inventaire sans modifier le stock. _(s'applique si: `perm:inventory.count.approve`)_

## 5. Ce qui peut différer pour vous

- **Comptage seul** (`!perm:inventory.count.approve`): Vous comptez et soumettez. L'approbation revient à une autre personne autorisée.

## 6. Ce que vous devez voir en cas de réussite

Après approbation, l'inventaire se clôt, le stock correspond aux chiffres comptés et le journal montre les ajustements avec compteur et approbateur.

## 7. Corriger, annuler ou revenir en arrière

- Avant approbation : rejetez avec **Rejeter l’inventaire** et recommencez. Après, les ajustements sont des enregistrements permanents ; une erreur se corrige par un autre ajustement motivé.

## 8. Problèmes courants

| Ce que vous voyez | Cause probable | Prochaine étape sûre |
|---|---|---|
| **Comptez chaque lot avant de soumettre : {{n}} encore vide(s).** | Certains lots n'ont pas de quantité comptée. | Comptez les lots restants puis soumettez. |
| **Saisissez un nombre entier supérieur ou égal à 0.** | Une quantité n'est pas un entier ≥ 0. | Corrigez la quantité signalée. |

## 9. Voir aussi, questions, version

- Guides liés: `p-stock-alerts`, `p-bank-reconciliation`
- Dernière vérification sur: origin/main@879d419 (vérifié par rapport au code et aux ressources de langue livrés ; capture locale synthétique uniquement là où une capture est indiquée)
- Commentaires: Utilisez le lien de commentaires du panneau du guide pour signaler tout écart avec l'écran.

> NEEDS_NATIVE_REVIEW : étapes cliniques, financières ou de consentement ; traduction automatique, à faire relire par un locuteur natif avant publication.
