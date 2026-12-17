---
guideId: p-pos-receipt-return
product: pharmacy
locale: fr
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: FINANCIAL
personas: [cashier, manager]
lastVerified: origin/main@879d419
---

# Réimprimer un reçu, puis retourner, échanger ou annuler une vente

## 1. Objectif

- Qui: Caissier pour les réimpressions ; retour, échange et annulation exigent l'approbation d'un responsable.
- Résultat: Le reçu est imprimé depuis le navigateur ou la vente est corrigée par un retour, échange ou annulation enregistré.

## 2. Où commencer

- Chemin: Point de vente › Ventes
- Raccourci d'ouverture: `/pos`
- Sur téléphone ou tablette: L'application est une application web tactile : ouvrez le même écran dans un navigateur de téléphone ou de tablette.

## 3. Avant de commencer

- La vente figure dans la liste de la session en cours. L'application n'a pas d'écran de configuration d'imprimante : l'impression passe par la boîte de dialogue du navigateur, où vous choisissez l'imprimante de reçus.

## 4. Étapes

1. Sélectionnez **Point de vente**.
2. Sélectionnez **Print receipt**. Sur la ligne de la vente. La boîte d'impression du navigateur s'ouvre : choisissez l'imprimante et imprimez.
3. Sélectionnez **Imprimer le reçu (80 mm)**. Juste après une vente, vous pouvez aussi utiliser **Imprimer le reçu (80 mm)** ou **Imprimer la facture A4** dans la fenêtre de fin.
4. Sélectionnez **Retour**. Choisissez les articles retournés. L'approbation d'un responsable est demandée. _(s'applique si: `perm:pos.sell`)_
5. Sélectionnez **Échange**. _(s'applique si: `perm:pos.sell`)_
6. Sélectionnez **Annuler**. Toute la vente est annulée et chaque article retourne en stock. Confirmez avec **Annuler la vente**. _(s'applique si: `perm:pos.sell`)_

## 5. Ce qui peut différer pour vous

- **Approbation d'un responsable** (`!perm:pos.refund_approve`): **Returns and voids need manager approval.** Un responsable saisit son e-mail et son mot de passe dans la fenêtre **Approbation d’un responsable** ; un responsable connecté n'en a pas besoin.
- **Partiellement retournée** (`state:sale=PARTIALLY_RETURNED`): La vente affiche **Partiellement retournée** et ne peut plus être annulée en entier.

## 6. Ce que vous devez voir en cas de réussite

Une réimpression ouvre la boîte d'impression avec le reçu. Un retour, échange ou annulation affiche « Enregistré » et le statut de la vente change.

## 7. Corriger, annuler ou revenir en arrière

- Une annulation ou un retour ne se défait pas depuis cet écran. En cas d'erreur, saisissez une nouvelle vente des mêmes articles et prévenez le responsable pour que le dossier soit expliqué.

## 8. Problèmes courants

| Ce que vous voyez | Cause probable | Prochaine étape sûre |
|---|---|---|
| Rien ne s'imprime | Le navigateur a bloqué la fenêtre d'impression ou aucune imprimante n'est choisie. | Autorisez les fenêtres pop-up pour ce site, choisissez l'imprimante dans la boîte d'impression et réessayez. |

## 9. Voir aussi, questions, version

- Guides liés: `p-pos-sale`, `p-shift-close`
- Dernière vérification sur: origin/main@879d419 (vérifié par rapport au code et aux ressources de langue livrés ; capture locale synthétique uniquement là où une capture est indiquée)
- Commentaires: Utilisez le lien de commentaires du panneau du guide pour signaler tout écart avec l'écran.

> Ces libellés s'affichent en anglais à l'écran (texte en attente de relecture native): "Print receipt"

> NEEDS_NATIVE_REVIEW : étapes cliniques, financières ou de consentement ; traduction automatique, à faire relire par un locuteur natif avant publication.
