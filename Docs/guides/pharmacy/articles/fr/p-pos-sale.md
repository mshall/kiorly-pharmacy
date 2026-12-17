---
guideId: p-pos-sale
product: pharmacy
locale: fr
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: FINANCIAL
personas: [cashier, assistant, pharmacist]
lastVerified: origin/main@879d419
---

# Encaisser une vente : session, scan, paiement, validation

## 1. Objectif

- Qui: Caissier, assistant ou pharmacien autorisé à la caisse.
- Résultat: Une vente terminée avec un numéro de reçu, le stock diminué et les paiements saisis enregistrés sur la session ouverte.

## 2. Où commencer

- Chemin: Point de vente
- Raccourci d'ouverture: `/pos`
- Sur téléphone ou tablette: La caisse est une application web tactile qui fonctionne sur tablette. Utilisez un ordinateur ou une tablette ; un téléphone reste possible mais petit.

## 3. Avant de commencer

- Ouvrez une session avant de vendre (**Ouvrez une session de caisse pour commencer à vendre.**). L'ouverture exige l'autorisation de session.
- Les médicaments sur ordonnance et contrôlés ne se vendent pas ici : délivrez-les depuis l'écran des ordonnances.

## 4. Étapes

1. Sélectionnez **Point de vente**.
2. Sélectionnez **Ouvrir la session**. Saisissez **Fonds de caisse d’ouverture** et confirmez. _(s'applique si: `perm:pos.shift AND state:shift=NONE`)_
3. Renseignez **Scannez un code-barres ou saisissez un nom**. Scannez le code-barres ou tapez une partie du nom et choisissez le produit. Répétez pour chaque article. _(s'applique si: `perm:pos.sell`)_
4. Renseignez **Code du bon de réduction**. Facultatif : saisissez un coupon puis sélectionnez **Appliquer**. _(s'applique si: `perm:pos.sell`)_
5. Sélectionnez **Pay**. Le raccourci F9 fait de même. _(s'applique si: `perm:pos.sell`)_
6. Choisissez **Mode de paiement**. _(s'applique si: `perm:pos.sell`)_
7. Renseignez **Montant**. Sélectionnez **Montant exact** pour le montant dû puis **Add payment**. Répétez pour un paiement fractionné. _(s'applique si: `perm:pos.sell`)_
8. Sélectionnez **Finaliser la vente**. Seulement quand **Montant à payer** atteint zéro. _(s'applique si: `perm:pos.sell`)_
9. Sélectionnez **Nouvelle vente**. _(s'applique si: `perm:pos.sell`)_

## 5. Ce qui peut différer pour vous

- **Carte, portefeuille, autres** (`perm:pos.sell`): La caisse enregistre le mode et le montant saisis. Elle ne débite pas un terminal de carte depuis cet écran : encaissez d'abord sur votre terminal, puis saisissez ici. Modes : espèces, carte, InstaPay, Fawry, portefeuille, crédit client et points de fidélité (si le client en a).
- **Vente assurée** (`flag:pharmacy.insurer_claims`): Une option **Assurance** apparaît quand les demandes d'assurance sont activées. Choisissez d'abord le client.
- **Mettre un panier en attente** (`perm:pos.sell`): **Mettre le panier en attente** met le panier de côté ; retrouvez-le sous **Paniers en attente** puis **Reprendre**.

## 6. Ce que vous devez voir en cas de réussite

Une fenêtre « Vente terminée » affiche l'aperçu du reçu avec son numéro et la monnaie à rendre.

## 7. Corriger, annuler ou revenir en arrière

- Avant de finaliser, retirez un article avec les boutons de quantité, videz le panier ou retirez un paiement de la liste. Après, utilisez la liste des ventes pour retour, échange ou annulation (voir le guide du reçu) ; retours et annulations exigent l'approbation d'un responsable.

## 8. Problèmes courants

| Ce que vous voyez | Cause probable | Prochaine étape sûre |
|---|---|---|
| **Code-barres introuvable** | Le code-barres n'est pas au catalogue. | Cherchez par nom. Si le produit est nouveau, demandez au responsable du catalogue. |
| **This item needs a prescription. Use the Rx queue.** | L'article exige une ordonnance. | Délivrez-le depuis l'écran des ordonnances. |
| **Ouvrez d’abord une session de caisse.** | Aucune session n'est ouverte. | Ouvrez une session (autorisation requise) et réessayez. |

## 9. Voir aussi, questions, version

- Guides liés: `p-pos-offline-uncertain`, `p-pos-receipt-return`, `p-shift-close`, `p-barcode-scan`
- Dernière vérification sur: origin/main@879d419 (vérifié par rapport au code et aux ressources de langue livrés ; capture locale synthétique uniquement là où une capture est indiquée)
- Commentaires: Utilisez le lien de commentaires du panneau du guide pour signaler tout écart avec l'écran.

> Ces libellés s'affichent en anglais à l'écran (texte en attente de relecture native): "Pay"

> NEEDS_NATIVE_REVIEW : étapes cliniques, financières ou de consentement ; traduction automatique, à faire relire par un locuteur natif avant publication.
