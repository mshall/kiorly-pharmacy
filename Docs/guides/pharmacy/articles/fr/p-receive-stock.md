---
guideId: p-receive-stock
product: pharmacy
locale: fr
dir: ltr
status: MACHINE_DRAFT
riskTier: OPERATIONAL
personas: [assistant, pharmacist, manager]
lastVerified: origin/main@879d419
---

# Réceptionner une livraison : lots, péremption, chaîne du froid et facture fournisseur

## 1. Objectif

- Qui: Assistant, pharmacien ou responsable autorisé à réceptionner.
- Résultat: Chaque ligne devient un lot avec péremption et coût en stock, lié au bon de commande ou noté comme réception directe.

## 2. Où commencer

- Chemin: Réception
- Raccourci d'ouverture: `/receiving`
- Sur téléphone ou tablette: L'application est une application web tactile : ouvrez le même écran dans un navigateur de téléphone ou de tablette.

## 3. Avant de commencer

- Ayez le bon de livraison ou la facture et les boîtes en main.

## 4. Étapes

1. Sélectionnez **Réception**.
2. Choisissez **Fournisseur**. Pour une commande préalable choisissez **Bon de commande** ; sinon **Réception directe (sans bon de commande)**. _(s'applique si: `perm:inventory.receive`)_
3. Renseignez **Supplier invoice no.**. Ajoutez **Invoice total** pour que l'écran affiche **Écart de facture**. _(s'applique si: `perm:inventory.receive`)_
4. Renseignez **Scanner le code-barres (GS1)**. Scannez chaque boîte ou utilisez **Ou rechercher un produit**. _(s'applique si: `perm:inventory.receive`)_
5. Renseignez **Lot**. Sur chaque ligne, comparez **Lot**, **Péremption**, **Qté** et **Coût unitaire** avec la boîte. _(s'applique si: `perm:inventory.receive`)_
6. Renseignez **Température (°C)**. Seulement pour les produits à chaîne du froid : saisissez la température mesurée à la livraison. _(s'applique si: `perm:inventory.receive AND state:line=COLD_CHAIN`)_
7. Sélectionnez **Confirmer la réception**. Le bouton attend l'état **Prêt à réceptionner**. _(s'applique si: `perm:inventory.receive`)_

## 5. Ce qui peut différer pour vous

- **Livraison fractionnée** (`state:invoice=ALREADY_RECEIVED`): Si les marchandises d'une facture arrivent en plusieurs fois, renseignez **Livraison fractionnée : pourquoi cette facture est-elle réceptionnée à nouveau ?**. Sinon un numéro de facture répété est refusé.
- **Chaîne du froid** (`state:line=COLD_CHAIN`): Une mesure hors de 2–8 °C met le lot en quarantaine.

## 6. Ce que vous devez voir en cas de réussite

« Stock reçu » apparaît et la liste se vide pour la livraison suivante. Les nouveaux lots apparaissent en stock avec leur péremption.

## 7. Corriger, annuler ou revenir en arrière

- Avant confirmation, retirez la ligne erronée. Après, une quantité fausse se corrige par un ajustement de stock motivé (voir le guide des alertes) ; une livraison abîmée ou erronée repart par un retour fournisseur.

## 8. Problèmes courants

| Ce que vous voyez | Cause probable | Prochaine étape sûre |
|---|---|---|
| Ce numéro de facture fournisseur a déjà été reçu | Une facture en double est bloquée pour éviter de réceptionner deux fois. | Vérifiez d'abord la réception précédente. N'utilisez le motif de livraison fractionnée que si la marchandise arrive vraiment en plusieurs fois. |
| **{{count}} ligne(s) à compléter** | Une ligne n'a pas de lot, péremption, coût ou température. | Renseignez les informations manquantes sur les lignes signalées. |

## 9. Voir aussi, questions, version

- Guides liés: `p-stock-alerts`, `p-purchasing`, `p-barcode-scan`
- Dernière vérification sur: origin/main@879d419 (vérifié par rapport au code et aux ressources de langue livrés ; capture locale synthétique uniquement là où une capture est indiquée)
- Commentaires: Utilisez le lien de commentaires du panneau du guide pour signaler tout écart avec l'écran.

> Ces libellés s'affichent en anglais à l'écran (texte en attente de relecture native): "Supplier invoice no."
