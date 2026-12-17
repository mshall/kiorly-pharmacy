---
guideId: p-transfers
product: pharmacy
locale: fr
dir: ltr
status: MACHINE_DRAFT
riskTier: OPERATIONAL
personas: [manager, chain_ops]
lastVerified: origin/main@879d419
---

# Transférer du stock entre succursales

## 1. Objectif

- Qui: Responsable ou opérations de chaîne autorisé aux transferts.
- Résultat: Le stock passe d'une succursale à l'autre par lot, en deux temps : expédition puis réception.

## 2. Où commencer

- Chemin: Stock › Transferts
- Raccourci d'ouverture: `/inventory`
- Sur téléphone ou tablette: L'application est une application web tactile : ouvrez le même écran dans un navigateur de téléphone ou de tablette.

## 3. Avant de commencer

- Votre pharmacie est sur l'offre Chaîne : sinon l'écran indique que les transferts l'exigent.

## 4. Étapes

1. Sélectionnez **Stock**.
2. Sélectionnez **Transferts**. _(s'applique si: `perm:inventory.transfer`)_
3. Sélectionnez **Nouveau transfert**. _(s'applique si: `perm:inventory.transfer`)_
4. Choisissez **Site de destination**. _(s'applique si: `perm:inventory.transfer`)_
5. Choisissez **Choisir un lot**. Choisissez chaque lot et une quantité entière jusqu'au disponible. _(s'applique si: `perm:inventory.transfer`)_
6. Sélectionnez **Expédier**. À la succursale d'envoi, quand la marchandise part. _(s'applique si: `perm:inventory.transfer AND state:transfer=REQUESTED`)_
7. Sélectionnez **Réceptionner**. À destination, après vérification des lots et quantités. _(s'applique si: `perm:inventory.transfer AND state:transfer=IN_TRANSIT`)_

## 5. Ce qui peut différer pour vous

- **Hors offre Chaîne** (`state:plan!=CHAIN`): **Les transferts entre sites nécessitent la formule Réseau.**
- **Médicament contrôlé** (`state:lot=CONTROLLED`): **Médicament contrôlé : un second membre de l’équipe doit contresigner.**

## 6. Ce que vous devez voir en cas de réussite

Le transfert passe de demandé à en transit puis reçu sur sa ligne ; le stock n'apparaît à destination qu'après réception.

## 7. Corriger, annuler ou revenir en arrière

- Tant qu'il est seulement demandé, annulez-le avec **Annuler** et confirmez **Annuler le transfert** : la demande se ferme sans mouvement de stock.

## 8. Problèmes courants

| Ce que vous voyez | Cause probable | Prochaine étape sûre |
|---|---|---|
| **Saisissez un nombre entier de 1 à {{max}}.** | La quantité n'est pas un entier dans le disponible. | Saisissez une quantité dans la limite indiquée. |
| **Ce lot figure déjà sur une autre ligne.** | Le même lot figure sur deux lignes. | Gardez une ligne par lot. |

## 9. Voir aussi, questions, version

- Guides liés: `p-purchasing`, `p-stock-count`
- Dernière vérification sur: origin/main@879d419 (vérifié par rapport au code et aux ressources de langue livrés ; capture locale synthétique uniquement là où une capture est indiquée)
- Commentaires: Utilisez le lien de commentaires du panneau du guide pour signaler tout écart avec l'écran.
