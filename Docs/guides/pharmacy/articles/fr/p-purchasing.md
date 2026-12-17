---
guideId: p-purchasing
product: pharmacy
locale: fr
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: OPERATIONAL_FINANCIAL
personas: [manager, chain_ops]
lastVerified: origin/main@879d419
---

# Réapprovisionner : suggestions, bons de commande, rapprochement et retours fournisseur

## 1. Objectif

- Qui: Responsable ou achats autorisé aux bons de commande ; approuver les changements fournisseur exige l'autorisation d'approbation.
- Résultat: Des bons de commande sont créés depuis les suggestions de stock bas, envoyés au fournisseur, réceptionnés et rapprochés de la facture.

## 2. Où commencer

- Chemin: Achats › Suggestions de réassort
- Raccourci d'ouverture: `/purchasing`
- Sur téléphone ou tablette: L'application est une application web tactile : ouvrez le même écran dans un navigateur de téléphone ou de tablette.

## 3. Avant de commencer

- Les fournisseurs existent (ajoutez-les sous Fournisseurs). Les niveaux min/max par produit pilotent les suggestions.

## 4. Étapes

1. Sélectionnez **Achats**.
2. Sélectionnez **Suggestions de réassort**. _(s'applique si: `perm:po.write`)_
3. Sélectionnez **Sélectionner toutes les suggestions**. Ou cochez seulement les suggestions voulues. **Définir le min/max d’un produit** modifie min et max d'un produit. _(s'applique si: `perm:po.write`)_
4. Sélectionnez **Créer les bons de commande**. _(s'applique si: `perm:po.write`)_
5. Sélectionnez **Bons de commande**. Ouvrez la liste des bons de commande puis envoyez avec **Envoyer par WhatsApp** ou **Envoyer par e-mail**. _(s'applique si: `perm:po.write`)_
6. Sélectionnez **Approuver les modifications**. Si le fournisseur a proposé des changements via son lien, approuvez ou rejetez ici. _(s'applique si: `perm:po.approve AND flag:pharmacy.supplier_order_link`)_
7. Sélectionnez **Réception**. Réceptionnez la marchandise contre la commande (voir le guide de réception). _(s'applique si: `perm:inventory.receive`)_
8. Sélectionnez **Rapprochement à trois voies**. Comparez commandé, reçu et facturé. En cas d'écart, **Accepter l’écart** exige un motif écrit consigné au journal d'audit. _(s'applique si: `perm:po.write`)_
9. Sélectionnez **Retour au fournisseur**. Pour des marchandises à renvoyer : dans Stock, ouvrez le lot et saisissez un motif. Les retours figurent sous **Retours fournisseurs**. _(s'applique si: `perm:inventory.adjust`)_

## 5. Ce qui peut différer pour vous

- **Offre allégée** (`state:plan=LITE`): **Les bons de commande, le crédit fournisseur et le réassort automatique font partie de la formule Pro. Les rappels et la réception sont toujours disponibles.**
- **Lien fournisseur désactivé** (`!flag:pharmacy.supplier_order_link`): **Les liens de commande fournisseur sont désactivés pour cette pharmacie (pharmacy.supplier_order_link).**

## 6. Ce que vous devez voir en cas de réussite

« Bons de commande créés » apparaît et chaque bon est listé avec son statut (brouillon, envoyé, partiellement reçu, reçu).

## 7. Corriger, annuler ou revenir en arrière

- Un bon brouillon peut être annulé depuis sa ligne. Pour un bon envoyé, le lien fournisseur se retire avec **Retirer le lien** (motif requis) et un nouveau lien peut être envoyé.

## 8. Problèmes courants

| Ce que vous voyez | Cause probable | Prochaine étape sûre |
|---|---|---|
| **Aucun réassort nécessaire** | Tous les produits dépassent leur minimum. | Rien à commander. Vérifiez les minimums si vous attendiez des suggestions. |
| **Les chiffres ne concordent pas** | Quantités ou prix commandés, reçus et facturés diffèrent. | Vérifiez livraison et facture avec le fournisseur avant d'accepter l'écart. |

## 9. Voir aussi, questions, version

- Guides liés: `p-receive-stock`, `p-transfers`, `p-stock-alerts`
- Dernière vérification sur: origin/main@879d419 (vérifié par rapport au code et aux ressources de langue livrés ; capture locale synthétique uniquement là où une capture est indiquée)
- Commentaires: Utilisez le lien de commentaires du panneau du guide pour signaler tout écart avec l'écran.

> NEEDS_NATIVE_REVIEW : étapes cliniques, financières ou de consentement ; traduction automatique, à faire relire par un locuteur natif avant publication.
