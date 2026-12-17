---
guideId: p-pos-offline-uncertain
product: pharmacy
locale: fr
dir: ltr
status: MACHINE_DRAFT, NEEDS_NATIVE_REVIEW
riskTier: FINANCIAL
personas: [cashier, assistant, manager]
lastVerified: origin/main@879d419
---

# Connexion perdue en caisse et que faire quand l'état d'un paiement est incertain

## 1. Objectif

- Qui: Caissier ou assistant ; un responsable résout les conflits hors ligne.
- Résultat: Les ventes en espèces hors ligne sont gardées sur l'appareil et envoyées au retour de la connexion ; aucune vente n'est saisie deux fois.

## 2. Où commencer

- Chemin: Point de vente
- Raccourci d'ouverture: `/pos`
- Sur téléphone ou tablette: L'application est une application web tactile : ouvrez le même écran dans un navigateur de téléphone ou de tablette.

## 3. Avant de commencer

- La vente hors ligne utilise le catalogue déjà chargé. S'il est vide, un message l'indique : connectez-vous une fois pour le charger.
- Seuls espèces ou crédit client sont acceptés hors ligne. Tout autre mode est refusé.

## 4. Étapes

1. Vérifiez **Mode hors ligne**. Quand la connexion tombe, la caisse affiche le bandeau hors ligne et continue avec le catalogue chargé.
2. Sélectionnez **Finaliser la vente**. Encaissez seulement en espèces. Le message **Enregistré hors ligne** confirme l'enregistrement sur l'appareil : **Pas de connexion. La vente est enregistrée sur cet appareil et sera synchronisée automatiquement.** _(s'applique si: `perm:pos.sell`)_
3. Sélectionnez **Synchroniser {{count}} en attente**. Au retour de la connexion la file part automatiquement ; sélectionnez ce bouton pour l'envoyer maintenant. _(s'applique si: `perm:pos.shift`)_
4. Sélectionnez **Ventes**. Avant de ré-encaisser une vente qui a échoué ou bloqué, ouvrez la liste des ventes et cherchez le reçu du client. S'il y figure, il est enregistré : ne le ressaisissez pas. _(s'applique si: `any(perm:pos.shift | perm:pos.cash_drawer)`)_
5. Sélectionnez **Conflits hors ligne**. Un responsable examine les ventes hors ligne non applicables (par ex. lot rappelé entre-temps) et choisit **Appliquer avec approbation** ou **Abandonner**. _(s'applique si: `perm:pos.shift AND perm:pos.refund_approve`)_

## 5. Ce qui peut différer pour vous

- **Carte ou portefeuille hors ligne** (`perm:pos.sell`): La caisse affiche : **Seuls les espèces ou le crédit client sont acceptés hors ligne.** Attendez la connexion ou prenez des espèces.
- **Pas responsable** (`!perm:pos.refund_approve`): **Conflits hors ligne** n'apparaît pas. Prévenez le responsable quand une synchronisation signale des ventes à examiner.

## 6. Ce que vous devez voir en cas de réussite

Après la synchronisation, un message indique combien de ventes ont été appliquées et combien sont à examiner. Les ventes appliquées figurent dans la liste avec leur numéro de reçu.

## 7. Corriger, annuler ou revenir en arrière

- Une vente en file qui n'a jamais eu lieu peut être écartée par un responsable sous **Conflits hors ligne**. Aucun stock ne bouge, aucun argent n'est enregistré.

## 8. Problèmes courants

| Ce que vous voyez | Cause probable | Prochaine étape sûre |
|---|---|---|
| **Impossible de vérifier si une session est ouverte.** | La caisse n'a pas pu vérifier la session, souvent un problème de connexion. | Utilisez le bouton de nouvelle tentative au retour de la connexion. N'ouvrez pas une deuxième session. |
| L'état du paiement par carte est incertain | Cette caisse ne dialogue pas avec un terminal de carte et ne peut pas dire si le terminal a débité le client. | Vérifiez d'abord le ticket ou l'appli du terminal et la liste des ventes. Ne redemandez jamais un paiement avant d'avoir vérifié les deux. |

## 9. Voir aussi, questions, version

- Guides liés: `p-pos-sale`, `p-shift-close`
- Dernière vérification sur: origin/main@879d419 (vérifié par rapport au code et aux ressources de langue livrés ; capture locale synthétique uniquement là où une capture est indiquée)
- Commentaires: Utilisez le lien de commentaires du panneau du guide pour signaler tout écart avec l'écran.

> NEEDS_NATIVE_REVIEW : étapes cliniques, financières ou de consentement ; traduction automatique, à faire relire par un locuteur natif avant publication.
