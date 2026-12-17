---
guideId: p-stock-alerts
product: pharmacy
locale: fr
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: CLINICAL_SAFETY_STOCK
personas: [pharmacist, manager]
lastVerified: origin/main@879d419
---

# Surveiller péremptions et stock bas, mettre un lot en quarantaine, passer en perte, saisir un rappel

## 1. Objectif

- Qui: Pharmacien ou responsable. Quarantaine et perte exigent l'autorisation correspondante ; un rappel exige l'autorisation de rappel.
- Résultat: Les lots périmés ou rappelés sont bloqués à la vente et à la délivrance et les actions sont enregistrées.

## 2. Où commencer

- Chemin: Stock
- Raccourci d'ouverture: `/inventory`
- Sur téléphone ou tablette: L'application est une application web tactile : ouvrez le même écran dans un navigateur de téléphone ou de tablette.

## 3. Avant de commencer

- Les alertes arrivent aussi dans Notifications pour les rôles qui peuvent les lire.

## 4. Étapes

1. Sélectionnez **Stock**.
2. Sélectionnez **Péremptions**. Les lots sont groupés selon la proximité de péremption (**Sous 30 jours**, **31–60 jours**, **61–90 jours**, **Périmés**). La page propose **Uniquement sous le minimum** pour les articles sous le minimum.
3. Sélectionnez **Lancer le contrôle des péremptions et les alertes**. Marque les lots périmés et crée les alertes. Un message indique le nombre. _(s'applique si: `perm:inventory.adjust`)_
4. Sélectionnez **Quarantaine**. Sur la ligne du lot. **Libérer** la remet en vente après vérification. _(s'applique si: `perm:inventory.quarantine`)_
5. Sélectionnez **Passer en perte**. Saisissez quantité et motif. Un médicament contrôlé exige un second membre du personnel. _(s'applique si: `any(perm:inventory.quarantine | perm:inventory.adjust)`)_
6. Sélectionnez **Ajuster / casse**. Pour casse ou mauvais comptage : le changement peut être négatif ; l'écran prévisualise **En stock** après. _(s'applique si: `perm:inventory.adjust`)_
7. Sélectionnez **Achats**. _(s'applique si: `perm:supplier.read`)_
8. Sélectionnez **Saisir un avis de rappel**. Ouvrez d'abord **Rappels**. Saisissez les numéros de lot imprimés. Les lots correspondants sont bloqués dans toutes les succursales. _(s'applique si: `perm:recall.manage`)_

## 5. Ce qui peut différer pour vous

- **Écart de chaîne du froid** (`perm:inventory.quarantine`): **Relever la température** : une mesure hors plage met le lot en quarantaine (**Hors de la plage 2–8 °C, le lot est mis en quarantaine**).
- **Sans autorisation** (`!perm:inventory.adjust`): Les boutons non autorisés sont masqués. Signalez à un pharmacien ou responsable tout lot périmé ou rappelé trouvé en rayon.

## 6. Ce que vous devez voir en cas de réussite

« Enregistré » apparaît ; le statut du lot change (quarantaine, bloqué, périmé) et il ne peut plus être choisi pour vente ou délivrance.

## 7. Corriger, annuler ou revenir en arrière

- **Libérer** lève la quarantaine. Un rappel se lève avec **Lever le rappel** quand le fournisseur le clôt. Pertes et ajustements sont des mouvements du journal : une erreur se corrige par un nouvel ajustement motivé, jamais par suppression.

## 8. Problèmes courants

| Ce que vous voyez | Cause probable | Prochaine étape sûre |
|---|---|---|
| **A reserved lot was blocked (recall, quarantine or expiry). Pick other lots.** | Un lot réservé pour une délivrance a été bloqué entre-temps. | Ouvrez l'ordonnance et resélectionnez les lots. |
| **Vous pouvez retirer {{n}} au maximum : c’est tout ce que ce lot a en stock.** | L'ajustement retire plus que le stock disponible. | Saisissez une quantité plus petite ou vérifiez le lot. |

## 9. Voir aussi, questions, version

- Guides liés: `p-receive-stock`, `p-purchasing`, `p-stock-count`
- Dernière vérification sur: origin/main@879d419 (vérifié par rapport au code et aux ressources de langue livrés ; capture locale synthétique uniquement là où une capture est indiquée)
- Commentaires: Utilisez le lien de commentaires du panneau du guide pour signaler tout écart avec l'écran.

> NEEDS_NATIVE_REVIEW : étapes cliniques, financières ou de consentement ; traduction automatique, à faire relire par un locuteur natif avant publication.
